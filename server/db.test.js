// server/db.test.js
const {
  openDb, createUser, findUserByNickname, findUserById, deleteUser,
  listUsers, createInvite, consumeInvite, listInvites, revokeInvite,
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

function createUserFor(db) {
  const { createUser } = require('./db');
  return createUser(db, { nickname: 'alice', passwordHash: 'x' });
}
