import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import { assert } from "chai";
import { WhiteboardNodes } from "client/store";
import {
  boardContainer,
  login,
  logout,
  OPERATOR,
  resetService,
  seedHuntSizedBoard,
  setLocation,
  stabilize,
  TestApp,
} from "./harness";

// Jolly Roger's whiteboardScale: a board the size of a real hunt's (200
// puzzles in 20 rounds, each with a meta, 300 ink strokes of 100 points over
// the first rounds, 50 sticky notes and 50 lines), opened on its first
// round's frame. Seeded through test mode (huntSizedBoard) where Jolly Roger
// seeded it with a method, and opened through the board's page.

const INK_STROKES = 300;

// Ceilings well above what the board takes, so a run on a slow machine
// passes and only a real regression fails.
const FIRST_CARD_CEILING_MS = 8000;
const INK_SHOWN_CEILING_MS = 8000;
const DRAG_SAVED_CEILING_MS = 2000;

describe("hunt-sized whiteboard", function () {
  before(async function () {
    this.timeout(20000);
    await resetService();
    await login(OPERATOR);
  });

  after(function () {
    cleanup();
    logout();
  });

  it("shows its first card and its ink, and saves a drag, in good time", async function () {
    this.timeout(90000);
    const { boardId, firstFrame } = await seedHuntSizedBoard();
    // The page's socket said hello before the board filled up, so it opens
    // afresh to be sent the whole of it
    await login(OPERATOR);

    // Opens on the first round's frame at zoom 1
    localStorage.setItem(
      `whiteboard:viewport:${boardId}`,
      JSON.stringify({
        x: 100 - firstFrame.x,
        y: 100 - firstFrame.y,
        zoom: 1,
      }),
    );

    try {
      setLocation(`/boards/${boardId}`);
      let opened = 0;
      await act(async () => {
        await stabilize();
        opened = performance.now();
        render(<TestApp />, { container: boardContainer() });
      });
      const cardShown = (timeout: number) =>
        waitFor(
          () => {
            const found = document.querySelector<HTMLElement>(
              ".react-flow__node-puzzle",
            );
            assert.exists(found);
            return found;
          },
          { timeout, interval: 20 },
        );
      await cardShown(30000);
      const firstCardMs = performance.now() - opened;

      // Every stroke has arrived and those in view are drawn, so the drag
      // below runs with the whole board there
      await waitFor(
        () => {
          assert.equal(
            WhiteboardNodes.find({
              board: boardId,
              type: "ink",
              points: { $exists: true },
            }).count(),
            INK_STROKES,
          );
          assert.exists(
            document.querySelector(".react-flow__node-ink path[d^='M']"),
          );
        },
        { timeout: 30000, interval: 20 },
      );
      const inkShownMs = performance.now() - opened;

      await act(async () => {
        await stabilize();
      });
      // A card shown once everything has arrived, which needn't be the
      // first one drawn
      const shown = await cardShown(10000);
      const cardId = shown.dataset.id!;
      const before = WhiteboardNodes.findOne(cardId)!.position;
      const box = shown.getBoundingClientRect();
      const start = {
        clientX: box.left + box.width / 2,
        clientY: box.top + box.height / 2,
      };
      const mouse = { button: 0, view: window };
      const to = {
        ...mouse,
        clientX: start.clientX + 30,
        clientY: start.clientY + 20,
      };
      // The first move starts the drag; the card is saved when it's let
      // go, which is what's timed.
      await act(async () => {
        fireEvent.mouseDown(shown, { ...mouse, ...start });
        await stabilize();
      });
      for (const point of [
        { ...mouse, clientX: start.clientX + 2, clientY: start.clientY },
        to,
      ]) {
        await act(async () => {
          fireEvent.mouseMove(window, point);
          await stabilize();
        });
      }
      const dropped = performance.now();
      act(() => {
        fireEvent.mouseUp(window, to);
      });
      await waitFor(
        () => {
          const saved = WhiteboardNodes.findOne(cardId)!;
          assert.notDeepEqual(saved.position, before);
        },
        { timeout: 30000, interval: 20 },
      );
      const dragSavedMs = performance.now() - dropped;

      console.log(
        `[scale] first card ${Math.round(firstCardMs)} ms, ink ${Math.round(inkShownMs)} ms, drag saved ${Math.round(dragSavedMs)} ms`,
      );
      assert.isBelow(firstCardMs, FIRST_CARD_CEILING_MS);
      assert.isBelow(inkShownMs, INK_SHOWN_CEILING_MS);
      assert.isBelow(dragSavedMs, DRAG_SAVED_CEILING_MS);
    } finally {
      localStorage.removeItem(`whiteboard:viewport:${boardId}`);
    }
  });
});
