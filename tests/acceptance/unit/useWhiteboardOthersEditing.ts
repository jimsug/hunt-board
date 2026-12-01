import { act, cleanup, renderHook } from "@testing-library/react";
import { assert } from "chai";
import useWhiteboardOthersEditing from "client/hooks/useWhiteboardOthersEditing";
import { WhiteboardPresence } from "client/store";
import { Random } from "lib/compat/random";
import {
  EDITING_KEEPALIVE_MS,
  REMOTE_EDITING_TIMEOUT_MS,
} from "lib/whiteboard/remoteActivity";
import sinon from "sinon";

// The client's own copy of the collection, written to directly as the
// presence messages would, in the shape of Minimongo's local collection
type Presence = Parameters<typeof WhiteboardPresence.set>[0];
const local = {
  insert: (doc: Record<string, unknown>) => {
    WhiteboardPresence.set(doc as Presence);
    return doc._id as string;
  },
  update: (id: string, modifier: { $set: Record<string, unknown> }) => {
    const doc = WhiteboardPresence.findOne(id);
    if (!doc) return 0;
    WhiteboardPresence.set({ ...doc, ...modifier.$set } as Presence);
    return 1;
  },
  remove: (selector: Record<string, unknown>) => {
    const docs = WhiteboardPresence.find(selector as never).fetch();
    docs.forEach((doc) => WhiteboardPresence.remove(doc._id));
    return docs.length;
  },
};

describe("useWhiteboardOthersEditing", function () {
  let clock: sinon.SinonFakeTimers;
  let board: string;
  let ada: string;

  beforeEach(function () {
    clock = sinon.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "Date"],
    });
    board = Random.id();
    ada = Random.id();
  });

  afterEach(function () {
    cleanup();
    local.remove({ board });
    clock.restore();
  });

  const typingIn = (note: string) =>
    local.insert({ _id: Random.id(), board, user: ada, editing: note });

  it("names who's typing in what", function () {
    const note = Random.id();
    typingIn(note);
    const { result } = renderHook(() =>
      useWhiteboardOthersEditing(board, true),
    );
    assert.deepEqual(
      [...result.current],
      [[note, { user: ada, name: "Someone" }]],
    );
  });

  it("lets go 30 seconds after their presence last changed, and takes it back when it changes", function () {
    const note = Random.id();
    const doc = typingIn(note);
    const { result } = renderHook(() =>
      useWhiteboardOthersEditing(board, true),
    );
    act(() => {
      clock.tick(20_000);
      local.update(doc, { $set: { cursor: { x: 1, y: 2 } } });
      clock.tick(REMOTE_EDITING_TIMEOUT_MS - 1);
    });
    assert.isTrue(result.current.has(note));
    act(() => {
      clock.tick(1);
    });
    assert.isFalse(result.current.has(note));
    act(() => {
      local.update(doc, { $set: { cursor: { x: 3, y: 4 } } });
    });
    assert.isTrue(result.current.has(note));
  });

  it("holds through a long edit while their client keeps refreshing it", function () {
    const note = Random.id();
    const doc = local.insert({
      _id: Random.id(),
      board,
      user: ada,
      editing: note,
      editingAt: new Date(),
    });
    const { result } = renderHook(() =>
      useWhiteboardOthersEditing(board, true),
    );
    const keepAlive = () =>
      act(() => {
        clock.tick(EDITING_KEEPALIVE_MS);
        local.update(doc, { $set: { editingAt: new Date() } });
      });
    // 40 seconds of typing with the pointer still
    for (let at = 0; at < 40_000; at += EDITING_KEEPALIVE_MS) {
      keepAlive();
      assert.isTrue(result.current.has(note));
    }
    act(() => {
      clock.tick(REMOTE_EDITING_TIMEOUT_MS);
    });
    assert.isFalse(result.current.has(note));
  });

  it("clears when they stop typing or leave", function () {
    const note = Random.id();
    const doc = typingIn(note);
    const { result } = renderHook(() =>
      useWhiteboardOthersEditing(board, true),
    );
    act(() => {
      local.update(doc, { $set: { editing: null } });
    });
    assert.equal(result.current.size, 0);
    act(() => {
      local.update(doc, { $set: { editing: note } });
    });
    assert.isTrue(result.current.has(note));
    act(() => {
      local.remove({ _id: doc });
    });
    assert.equal(result.current.size, 0);
  });

  it("doesn't re-render for a cursor moving when nobody is typing", function () {
    const doc = local.insert({ _id: Random.id(), board, user: ada });
    let renders = 0;
    renderHook(() => {
      renders += 1;
      return useWhiteboardOthersEditing(board, true);
    });
    const before = renders;
    act(() => {
      local.update(doc, { $set: { cursor: { x: 1, y: 2 } } });
    });
    assert.equal(renders, before);
  });

  it("shows nobody while turned off", function () {
    const note = Random.id();
    typingIn(note);
    const { result, rerender } = renderHook(
      ({ enabled }) => useWhiteboardOthersEditing(board, enabled),
      { initialProps: { enabled: true } },
    );
    assert.isTrue(result.current.has(note));
    rerender({ enabled: false });
    assert.equal(result.current.size, 0);
    rerender({ enabled: true });
    assert.isTrue(result.current.has(note));
  });
});
