import { describe, expect, it } from 'vitest';
import { FakeReddit } from './fakeReddit';

describe('FakeReddit posts', () => {
  it('records submitCustomPost options and returns post ids', async () => {
    const reddit = new FakeReddit();
    const post = await reddit.submitCustomPost({
      subredditName: 'boatyard_dev',
      title: 'Boat Yard · 2026-01-05 · Level 1: Calm Creek',
      entry: 'default',
      postData: { v: 1, levelId: 1 },
    });
    const second = await reddit.submitCustomPost({ title: 'Another' });
    expect(post.id).toBe('t3_fake1');
    expect(second.id).toBe('t3_fake2');
    expect(reddit.posts[0]?.opts.postData).toEqual({ v: 1, levelId: 1 });
    expect(reddit.posts[0]?.opts.subredditName).toBe('boatyard_dev');
  });

  it('records nothing when submitCustomPost is made to fail', async () => {
    const reddit = new FakeReddit();
    reddit.failNext('submitCustomPost', new Error('reddit down'));
    await expect(reddit.submitCustomPost({ title: 'x' })).rejects.toThrow(
      'reddit down'
    );
    expect(reddit.posts).toEqual([]);
    expect((await reddit.submitCustomPost({ title: 'x' })).id).toBe('t3_fake1');
  });
});

describe('FakeReddit comments', () => {
  it('records the parent, text and runAs of each comment', async () => {
    const reddit = new FakeReddit();
    const thread = await reddit.submitComment({
      id: 't3_fake1',
      text: 'Results thread',
    });
    const reply = await reddit.submitComment({
      id: thread.id,
      text: 'I delivered 3',
      runAs: 'USER',
    });
    expect(thread.id).toBe('t1_fake1');
    expect(reply.id).toBe('t1_fake2');
    expect(reddit.comments.map((c) => [c.parentId, c.text, c.runAs])).toEqual([
      ['t3_fake1', 'Results thread', 'APP'],
      ['t1_fake1', 'I delivered 3', 'USER'],
    ]);
  });

  it('records distinguish calls and supports getCommentById', async () => {
    const reddit = new FakeReddit();
    const thread = await reddit.submitComment({
      id: 't3_fake1',
      text: 'Results',
    });
    await thread.distinguish(true);
    expect(reddit.distinguishCalls).toEqual([
      { commentId: 't1_fake1', makeSticky: true },
    ]);
    expect(reddit.comments[0]?.distinguished).toEqual({ sticky: true });
    const again = await reddit.getCommentById('t1_fake1');
    expect(again.id).toBe('t1_fake1');
    await expect(reddit.getCommentById('t1_missing')).rejects.toThrow(
      /not found/
    );
  });

  it('leaves the comment undistinguished when distinguish fails', async () => {
    const reddit = new FakeReddit();
    reddit.failNext('distinguish');
    const thread = await reddit.submitComment({
      id: 't3_fake1',
      text: 'Results',
    });
    await expect(thread.distinguish(true)).rejects.toThrow();
    expect(reddit.comments[0]?.distinguished).toBeUndefined();
    expect(reddit.distinguishCalls).toEqual([]);
  });

  it('failWhen can target comments posted as the user', async () => {
    const reddit = new FakeReddit();
    reddit.failWhen((call) =>
      call.method === 'submitComment' &&
      JSON.stringify(call.args).includes('"USER"')
        ? new Error('comment_failed')
        : undefined
    );
    await expect(
      reddit.submitComment({ id: 't1_fake1', text: 'hi', runAs: 'USER' })
    ).rejects.toThrow('comment_failed');
    expect(
      (await reddit.submitComment({ id: 't3_fake1', text: 'app' })).id
    ).toBe('t1_fake1');
  });
});

describe('FakeReddit users and moderators', () => {
  it('returns undefined for unknown and logged-out users', async () => {
    const reddit = new FakeReddit();
    expect(await reddit.getUserById('t2_nobody')).toBeUndefined();
    expect(await reddit.getCurrentUser()).toBeUndefined();
    expect(await reddit.getCurrentUsername()).toBeUndefined();
  });

  it('stubs the current user', async () => {
    const reddit = new FakeReddit();
    reddit.setCurrentUser({ id: 't2_alice', username: 'alice' });
    expect(await reddit.getCurrentUsername()).toBe('alice');
    expect((await reddit.getCurrentUser())?.id).toBe('t2_alice');
    reddit.setCurrentUser(undefined);
    expect(await reddit.getCurrentUsername()).toBeUndefined();
  });

  it('stubs moderator permissions globally and per subreddit', async () => {
    const reddit = new FakeReddit();
    reddit.addUser({ id: 't2_mod', username: 'mod' });
    reddit.addUser({ id: 't2_user', username: 'user' });
    reddit.setModerator('t2_mod', ['posts']);
    reddit.setModerator('t2_mod', ['all'], 'boatyard_dev');
    const mod = await reddit.getUserById('t2_mod');
    const user = await reddit.getUserById('t2_user');
    expect(await mod?.getModPermissionsForSubreddit('boatyard_dev')).toEqual([
      'all',
    ]);
    expect(await mod?.getModPermissionsForSubreddit('elsewhere')).toEqual([
      'posts',
    ]);
    expect(await user?.getModPermissionsForSubreddit('boatyard_dev')).toEqual(
      []
    );
    reddit.setModerator('t2_mod', [], 'boatyard_dev');
    expect(await mod?.getModPermissionsForSubreddit('boatyard_dev')).toEqual(
      []
    );
  });
});
