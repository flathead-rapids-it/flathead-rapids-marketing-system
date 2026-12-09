// EventBridge Scheduler: one one-time schedule per campaign channel. The schedule calls this same
// Planner Lambda with { source, campaign_id, channel } at the chosen moment, then deletes itself.
import {
  SchedulerClient,
  CreateScheduleCommand,
  UpdateScheduleCommand,
  DeleteScheduleCommand,
  type CreateScheduleCommandInput,
} from '@aws-sdk/client-scheduler';
import { atExpression } from './schedule-rules.js';

export const FIRE_SOURCE = 'frys.scheduled-post';

export interface FireEvent {
  source: typeof FIRE_SOURCE;
  campaign_id: string;
  channel: string;
  /** Only for an extra post. Absent means the campaign's own post (id = campaign id), as in every timer made before posts existed. */
  post_id?: string;
  /** Only for a media item of an objective (campaign_id is then the objective id). */
  item_id?: string;
}

export interface SchedulerPort {
  /** Creates the timer, or moves it if it already exists. */
  set(campaignId: string, channel: string, at: Date, postId?: string, item?: boolean): Promise<void>;
  /** Deletes the timer. A timer that is already gone is fine. */
  remove(campaignId: string, channel: string, postId?: string): Promise<void>;
}

export interface SchedulerConfig {
  group: string;
  roleArn: string;
  targetArn: string;
}

/** Reads the config from the environment. Undefined when any part is missing: scheduling is then refused. */
export function schedulerConfigFromEnv(env: NodeJS.ProcessEnv = process.env): SchedulerConfig | undefined {
  const { SCHEDULE_GROUP: group, SCHEDULER_ROLE_ARN: roleArn, PLANNER_FUNCTION_ARN: targetArn, SCHEDULER_SERVICE_KEY: key } = env;
  return group && roleArn && targetArn && key ? { group, roleArn, targetArn } : undefined;
}

// Names are at most 64 characters: "post-" + 36 + "-" + up to 9 = 51. The name uses the POST id, which equals the
// campaign id for the campaign's own post, so a timer made before posts existed keeps its name.
export const scheduleName = (postId: string, channel: string) => `post-${postId}-${channel}`;

const isNamed = (err: unknown, name: string) => (err as { name?: string })?.name === name;

export function awsScheduler(cfg: SchedulerConfig, client: Pick<SchedulerClient, 'send'> = new SchedulerClient({})): SchedulerPort {
  return {
    async set(campaignId, channel, at, postId, item) {
      const extra = postId && postId !== campaignId ? postId : undefined;
      const input: CreateScheduleCommandInput = {
        Name: scheduleName(extra ?? campaignId, channel),
        GroupName: cfg.group,
        ScheduleExpression: atExpression(at),
        ScheduleExpressionTimezone: 'UTC',
        FlexibleTimeWindow: { Mode: 'OFF' },
        ActionAfterCompletion: 'DELETE',
        Target: {
          Arn: cfg.targetArn,
          RoleArn: cfg.roleArn,
          Input: JSON.stringify({ source: FIRE_SOURCE, campaign_id: campaignId, channel, ...(extra ? (item ? { item_id: extra } : { post_id: extra }) : {}) } satisfies FireEvent),
          // No retries: a second fire could only be a duplicate. The fire handler is also idempotent.
          RetryPolicy: { MaximumRetryAttempts: 0 },
        },
      };
      try {
        await client.send(new CreateScheduleCommand(input));
      } catch (err) {
        if (!isNamed(err, 'ConflictException')) throw err;
        await client.send(new UpdateScheduleCommand(input));
      }
    },
    async remove(campaignId, channel, postId) {
      try {
        await client.send(new DeleteScheduleCommand({ Name: scheduleName(postId && postId !== campaignId ? postId : campaignId, channel), GroupName: cfg.group }));
      } catch (err) {
        if (!isNamed(err, 'ResourceNotFoundException')) throw err;
      }
    },
  };
}
