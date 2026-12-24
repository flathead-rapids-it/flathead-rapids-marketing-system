// OAuth 1.0a signing. The vector is the public worked example from X's own "Creating a signature" page
// (docs.x.com/resources/fundamentals/authentication); its keys are documentation values, not real credentials.
import { authorizationHeader, oauthSignature, pctEncode } from '../../src/adapters/x/oauth1';

const creds = {
  consumer_key: 'xvz1evFS4wEEPTGEFPHBog',
  consumer_secret: 'kAcSOqF21Fu85e7zjz7ZN2U4ZRhfV3WpwPAoE3Z7kBw',
  access_token: '370773112-GmHxMAgYyLbNEtIKZeRNFsMKPR9EyMZeS9weJAEb',
  access_secret: 'LswwdoUaIvS8ltyTt5jkRh4J50vUPVVHtR2YPi5kE',
};
const input = {
  method: 'POST',
  baseUrl: 'https://api.twitter.com/1.1/statuses/update.json',
  params: [['include_entities', 'true'], ['status', 'Hello Ladies + Gentlemen, a signed OAuth request!']] as Array<[string, string]>,
  creds,
  timestamp: 1318622958,
  nonce: 'kYjzVBB8Y0ZFabxSWbWovY3uYSQ2pTgmZeNu2VS4cg',
};

describe('OAuth 1.0a', () => {
  it('matches the published worked example', () => {
    const { base, signature } = oauthSignature(input);
    expect(base.startsWith('POST&https%3A%2F%2Fapi.twitter.com%2F1.1%2Fstatuses%2Fupdate.json&include_entities%3Dtrue%26oauth_consumer_key%3Dxvz1evFS4wEEPTGEFPHBog')).toBe(true);
    expect(signature).toBe('hCtSmYh+iHYCEqBWrE7C7hYmtUk=');
  });

  it('percent-encodes per RFC 3986', () => {
    expect(pctEncode("a b!'()*~")).toBe('a%20b%21%27%28%29%2A~');
  });

  it('builds a sorted header and never contains a secret', () => {
    const h = authorizationHeader(input);
    expect(h).toMatch(/^OAuth oauth_consumer_key="xvz1evFS4wEEPTGEFPHBog", oauth_nonce="[^"]+", oauth_signature="[^"]+", oauth_signature_method="HMAC-SHA1", oauth_timestamp="1318622958", oauth_token="[^"]+", oauth_version="1.0"$/);
    expect(h).not.toContain(creds.consumer_secret);
    expect(h).not.toContain(creds.access_secret);
  });

  it('changes when a query parameter changes', () => {
    const a = oauthSignature(input).signature;
    const b = oauthSignature({ ...input, params: [...input.params, ['x', '1']] }).signature;
    expect(a).not.toBe(b);
  });
});
