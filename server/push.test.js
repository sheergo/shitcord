jest.mock('web-push');

const webPush = require('web-push');
const { configurePush, buildDmPayload, sendPush } = require('./push');

const SUB = { endpoint: 'https://push.example/1', keys: { p256dh: 'k', auth: 'a' } };

beforeEach(() => {
  jest.clearAllMocks();
  configurePush({ publicKey: 'pub', privateKey: 'priv', subject: 'mailto:x@example.com' });
});

describe('configurePush', () => {
  it('returns false and does not configure when keys are missing', () => {
    // The beforeEach configured valid keys, which called setVapidDetails —
    // clear that record before asserting this call did not add another.
    jest.clearAllMocks();
    expect(configurePush({})).toBe(false);
    expect(webPush.setVapidDetails).not.toHaveBeenCalled();
  });

  it('configures web-push when all values are present', () => {
    configurePush({ publicKey: 'pub', privateKey: 'priv', subject: 'mailto:x@example.com' });
    expect(webPush.setVapidDetails).toHaveBeenCalledWith('mailto:x@example.com', 'pub', 'priv');
  });

  it('returns false instead of throwing when keys are malformed', () => {
    // setVapidDetails rejects short keys / non-mailto subjects by throwing.
    // A throw here would crash server boot on a push misconfiguration.
    // This module is automocked, so the mock cannot throw on its own — make it
    // throw the way the real library does for these exact values. The final
    // assertion proves that is faithful, not a fabricated throw.
    webPush.setVapidDetails.mockImplementationOnce(() => {
      throw new Error('Vapid subject is not a valid URL. not-a-url');
    });
    expect(
      configurePush({ publicKey: 'short', privateKey: 'short', subject: 'not-a-url' })
    ).toBe(false);
    // The real library really does throw for these values, which is why the
    // guard (and this test) exists.
    expect(() =>
      jest.requireActual('web-push').setVapidDetails('not-a-url', 'short', 'short')
    ).toThrow(/Vapid subject is not a valid URL/);
  });
});

describe('buildDmPayload', () => {
  it('carries the sender, the text, and the sender uid for deep linking', () => {
    const p = buildDmPayload({ fromNickname: 'Ana', text: 'are you around?', fromUid: 7 });
    expect(p).toEqual({
      title: 'Ana',
      body: 'are you around?',
      tag: 'dm-7',
      data: { peer: 'Ana', peerUid: 7 },
    });
  });

  it('truncates a long message to 120 characters', () => {
    const p = buildDmPayload({ fromNickname: 'Ana', text: 'x'.repeat(300), fromUid: 7 });
    expect(p.body).toHaveLength(120);
  });
});

describe('sendPush', () => {
  it('reports ok on success', async () => {
    webPush.sendNotification.mockResolvedValue({ statusCode: 201 });
    await expect(sendPush(SUB, { title: 'a' })).resolves.toBe('ok');
  });

  it('reports gone on 410 so the caller can delete the row', async () => {
    webPush.sendNotification.mockRejectedValue({ statusCode: 410 });
    await expect(sendPush(SUB, { title: 'a' })).resolves.toBe('gone');
  });

  it('reports gone on 404', async () => {
    webPush.sendNotification.mockRejectedValue({ statusCode: 404 });
    await expect(sendPush(SUB, { title: 'a' })).resolves.toBe('gone');
  });

  it('reports error on 500 without treating the subscription as dead', async () => {
    webPush.sendNotification.mockRejectedValue({ statusCode: 500 });
    await expect(sendPush(SUB, { title: 'a' })).resolves.toBe('error');
  });
});
