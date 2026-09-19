// server/db.test.js
const {
  openDb, createUser, findUserByNickname, findUserById, deleteUser,
  listUsers, createInvite, consumeInvite, listInvites, revokeInvite,
  insertRoomMessage, insertDmMessage, listRoomMessages, listDmThreads,
  markDmDelivered, setRoomWatermark, getRoomWatermark,
  setDmWatermark, getDmWatermarks,
  upsertPushSubscription, deletePushSubscription, listPushSubscriptions,
} = require('./db');

function freshDb() {
  return openDb(':memory:');
}

describe('db users', () => {
  it('creates and finds a user', () => {
    const db = freshDb();
    const { id } = createUserFor(db);
    expect(findUserById(db, id).nickname).toBe('alice');
    expect(findUserByNickname(db, 'alice').id).toBe(id);
    expect(findUserByNickname(db, 'nobody')).toBeNull();
  });

  it('rejects duplicate nicknames', () => {
    const db = freshDb();
    createUserFor(db);
    expect(() => createUserFor(db)).toThrow(/UNIQUE/);
  });

  it('deletes a user and returns its nickname', () => {
    const db = freshDb();
    const { id } = createUserFor(db);
    expect(deleteUser(db, id)).toEqual({ nickname: 'alice' });
    expect(findUserById(db, id)).toBeNull();
    expect(deleteUser(db, 999)).toBeNull();
  });

  it('lists users', () => {
    const db = freshDb();
    createUserFor(db);
    expect(listUsers(db).map((u) => u.nickname)).toEqual(['alice']);
  });
});

describe('db invites', () => {
  it('consumes a code exactly once', () => {
    const db = freshDb();
    createInvite(db, 'abc');
    expect(consumeInvite(db, 'abc')).toBe(true);
    expect(consumeInvite(db, 'abc')).toBe(false);
  });

  it('lists and revokes invites', () => {
    const db = freshDb();
    createInvite(db, 'abc');
    createInvite(db, 'def');
    expect(listInvites(db).map((i) => i.code).sort()).toEqual(['abc', 'def']);
    expect(revokeInvite(db, 'abc')).toBe(true);
    expect(listInvites(db).map((i) => i.code)).toEqual(['def']);
  });
});

describe('db chat', () => {
  it('stores room messages and prunes to the newest 200', () => {
    const db = freshDb();
    const { id } = createUser(db, { nickname: 'alice', passwordHash: 'x' });
    for (let i = 1; i <= 205; i++) {
      insertRoomMessage(db, { uid: id, nickname: 'alice', text: `msg ${i}` });
    }
    const rows = listRoomMessages(db, 200);
    expect(rows.length).toBe(200);
    expect(rows[0].text).toBe('msg 205');   // newest first
    expect(rows[199].text).toBe('msg 6');
    // Ask past the prune limit: exposes the table's true size, so this fails
    // if the DELETE in insertRoomMessage is broken (LIMIT 200 would mask it).
    expect(listRoomMessages(db, 300).length).toBe(200);
  });

  it('stores DMs and lists threads with peer nicknames, newest activity first', () => {
    const db = freshDb();
    const a = createUser(db, { nickname: 'alice', passwordHash: 'x' });
    const b = createUser(db, { nickname: 'bob', passwordHash: 'x' });
    const c = createUser(db, { nickname: 'carol', passwordHash: 'x' });
    insertDmMessage(db, { fromUid: a.id, toUid: b.id, text: 'hi' });
    insertDmMessage(db, { fromUid: b.id, toUid: a.id, text: 'yo' });
    insertDmMessage(db, { fromUid: a.id, toUid: c.id, text: 'later' });
    const threads = listDmThreads(db, a.id, 50);
    expect(threads.map((t) => t.peerUid)).toEqual([c.id, b.id]); // carol thread is newest
    const bob = threads.find((t) => t.peerUid === b.id);
    expect(bob.nickname).toBe('bob');
    expect(bob.messages.map((m) => m.text)).toEqual(['yo', 'hi']);
  });

  it('caps each thread at perThreadLimit messages', () => {
    const db = freshDb();
    const a = createUser(db, { nickname: 'alice', passwordHash: 'x' });
    const b = createUser(db, { nickname: 'bob', passwordHash: 'x' });
    for (let i = 1; i <= 60; i++) {
      insertDmMessage(db, { fromUid: b.id, toUid: a.id, text: `m${i}` });
    }
    const threads = listDmThreads(db, a.id, 50);
    expect(threads[0].messages.length).toBe(50);
    expect(threads[0].messages[0].text).toBe('m60'); // newest first
    expect(threads[0].messages[49].text).toBe('m11');
  });

  it('marks delivered exactly once and returns sender uids', () => {
    const db = freshDb();
    const a = createUser(db, { nickname: 'alice', passwordHash: 'x' });
    const b = createUser(db, { nickname: 'bob', passwordHash: 'x' });
    const m = insertDmMessage(db, { fromUid: a.id, toUid: b.id, text: 'hi' });
    expect(markDmDelivered(db, [m.id])).toEqual([{ id: m.id, fromUid: a.id }]);
    expect(markDmDelivered(db, [m.id])).toEqual([]); // idempotent
  });

  it('tracks read watermarks for room and DMs', () => {
    const db = freshDb();
    const a = createUser(db, { nickname: 'alice', passwordHash: 'x' });
    const b = createUser(db, { nickname: 'bob', passwordHash: 'x' });
    const m1 = insertDmMessage(db, { fromUid: b.id, toUid: a.id, text: 'one' });
    const m2 = insertDmMessage(db, { fromUid: b.id, toUid: a.id, text: 'two' });
    setDmWatermark(db, a.id, b.id, m1.id);
    expect(getDmWatermarks(db, a.id)).toEqual([{ peerUid: b.id, lastMsgId: m1.id }]);
    setDmWatermark(db, a.id, b.id, m2.id);
    expect(getDmWatermarks(db, a.id)).toEqual([{ peerUid: b.id, lastMsgId: m2.id }]);
    setDmWatermark(db, a.id, b.id, m1.id); // lower id must not regress the max
    expect(getDmWatermarks(db, a.id)).toEqual([{ peerUid: b.id, lastMsgId: m2.id }]);

    const r1 = insertRoomMessage(db, { uid: b.id, nickname: 'bob', text: 'hey' });
    expect(getRoomWatermark(db, a.id)).toBe(0);
    setRoomWatermark(db, a.id, r1.id);
    expect(getRoomWatermark(db, a.id)).toBe(r1.id);
    const r2 = insertRoomMessage(db, { uid: b.id, nickname: 'bob', text: 'hey again' });
    setRoomWatermark(db, a.id, r2.id);
    expect(getRoomWatermark(db, a.id)).toBe(r2.id);
    setRoomWatermark(db, a.id, r1.id); // lower id must not regress the max
    expect(getRoomWatermark(db, a.id)).toBe(r2.id);
  });
});

function createUserFor(db) {
  const { createUser } = require('./db');
  return createUser(db, { nickname: 'alice', passwordHash: 'x' });
}

describe('push_subscriptions', () => {
  it('stores a subscription for a user', () => {
    const db = freshDb();
    const { id } = createUser(db, { nickname: 'ana', passwordHash: 'x' });
    upsertPushSubscription(db, { uid: id, endpoint: 'https://push.example/1', p256dh: 'k', auth: 'a' });
    const subs = listPushSubscriptions(db, id);
    expect(subs).toHaveLength(1);
    expect(subs[0].endpoint).toBe('https://push.example/1');
  });

  it('upserts on a repeated endpoint instead of duplicating', () => {
    const db = freshDb();
    const { id } = createUser(db, { nickname: 'ana', passwordHash: 'x' });
    upsertPushSubscription(db, { uid: id, endpoint: 'https://push.example/1', p256dh: 'old', auth: 'old' });
    upsertPushSubscription(db, { uid: id, endpoint: 'https://push.example/1', p256dh: 'new', auth: 'new' });
    const subs = listPushSubscriptions(db, id);
    expect(subs).toHaveLength(1);
    expect(subs[0].p256dh).toBe('new');
  });

  it('deletes by endpoint', () => {
    const db = freshDb();
    const { id } = createUser(db, { nickname: 'ana', passwordHash: 'x' });
    upsertPushSubscription(db, { uid: id, endpoint: 'https://push.example/1', p256dh: 'k', auth: 'a' });
    deletePushSubscription(db, 'https://push.example/1');
    expect(listPushSubscriptions(db, id)).toHaveLength(0);
  });

  it('keeps subscriptions of other users separate', () => {
    const db = freshDb();
    const a = createUser(db, { nickname: 'ana', passwordHash: 'x' });
    const b = createUser(db, { nickname: 'bob', passwordHash: 'x' });
    upsertPushSubscription(db, { uid: a.id, endpoint: 'https://push.example/a', p256dh: 'k', auth: 'a' });
    upsertPushSubscription(db, { uid: b.id, endpoint: 'https://push.example/b', p256dh: 'k', auth: 'a' });
    expect(listPushSubscriptions(db, a.id)).toHaveLength(1);
    expect(listPushSubscriptions(db, a.id)[0].endpoint).toBe('https://push.example/a');
  });

  it('drops a deleted user\'s subscriptions', () => {
    const db = freshDb();
    const { id } = createUser(db, { nickname: 'ana', passwordHash: 'x' });
    upsertPushSubscription(db, { uid: id, endpoint: 'https://push.example/1', p256dh: 'k', auth: 'a' });
    deleteUser(db, id);
    expect(listPushSubscriptions(db, id)).toHaveLength(0);
  });
});
