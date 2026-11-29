# Meta (Facebook + Instagram) setup

The Channel Publisher posts to the club's Facebook Page and Instagram with a Meta
**system user token**. The token lives only in AWS Secrets Manager.

## Store or replace the token

Run in your own terminal, signed in to AWS (`aws login`). The token is typed at a
hidden prompt, so it never shows on screen, in shell history, or in the process list.

```bash
read -rs META_TOKEN   # paste the token, press Enter (nothing is shown)
printf %s "$META_TOKEN" | aws secretsmanager put-secret-value \
  --secret-id frys-staging/channels/meta-system-user-token \
  --secret-string file:///dev/stdin \
  --region us-east-2
unset META_TOKEN
```

Check it was stored, without showing it:

```bash
aws secretsmanager describe-secret --secret-id frys-staging/channels/meta-system-user-token \
  --region us-east-2 --query '{name:Name,changed:LastChangedDate}'
```

Never paste the token into chat, email, a ticket, or a file in the repo.

## Who can read it

Only the Channel Publisher's Lambda role is given `secretsmanager:GetSecretValue` on
this secret. Account admins can also read it.

## Replace or revoke

- **Replace:** generate a new token for the system user, then run the store command again.
- **Revoke:** in Meta Business Settings, open the system user and revoke its tokens. Then store the new one.

## Where the token comes from

Meta Business Settings: Users, System users, then the system user, then **Generate token**.
Choose the app, expiry **Never**, and these permissions:
`pages_show_list`, `pages_read_engagement`, `pages_manage_posts`,
`instagram_basic`, `instagram_content_publish`, `business_management`.
