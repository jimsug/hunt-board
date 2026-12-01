import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { assert } from "chai";
import { setWhiteboardLive } from "client/methods";
import FixtureHunt from "lib/fixtureHunt";
import type { BoardConnection } from "./harness";
import {
  boardContainer,
  connectOther,
  disconnectOther,
  JR_URL,
  login,
  logout,
  OPERATOR,
  puzzleBoardOf,
  resetService,
  SECOND,
  setLocation,
  stabilize,
  TestApp,
} from "./harness";

// A puzzle's own board, as Jolly Roger embeds it beside the puzzle's sheet:
// none of the hunt board's controls for cards, rounds and feeders, and a
// follow asked for by the page around it.

const settle = async () => {
  await act(async () => {
    await stabilize();
  });
};

const open = async (boardId: string) => {
  cleanup();
  setLocation(`/boards/${boardId}`);
  await settle();
  render(<TestApp />, { container: boardContainer() });
  await screen.findByRole(
    "button",
    { name: /^Select and move/ },
    { timeout: 20000 },
  );
  await settle();
};

// What only means something on the hunt's board
const HUNT_ONLY = [
  "Show feeder arrows",
  /^Not on the board/,
  "Reset layout…",
  "Lock layout",
];

// A message from Jolly Roger's page around the board
const fromJollyRoger = (data: unknown) =>
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data, origin: JR_URL }));
  });

describe("a puzzle's board", function () {
  const puzzleId = FixtureHunt.puzzles[0]!._id;
  let huntBoard: string;
  let puzzleBoard: string;

  before(async function () {
    this.timeout(30000);
    ({ boardId: huntBoard } = await resetService());
    puzzleBoard = await puzzleBoardOf(puzzleId);
  });

  after(function () {
    cleanup();
    logout();
  });

  it("leaves out the hunt board's controls for cards, rounds and feeders", async function () {
    this.timeout(60000);
    await login(OPERATOR);
    await open(huntBoard);
    for (const name of HUNT_ONLY) {
      assert.exists(screen.queryByRole("button", { name }), String(name));
    }

    await login(OPERATOR, { puzzle: puzzleId });
    await open(puzzleBoard);
    for (const name of HUNT_ONLY) {
      assert.notExists(screen.queryByRole("button", { name }), String(name));
    }
    // Drawing and notes are all still there
    assert.exists(screen.getByRole("button", { name: /^Draw/ }));
    assert.exists(screen.getByRole("button", { name: /^Sticky note/ }));
  });

  describe("following someone the page asks it to", function () {
    let other: BoardConnection | undefined;

    afterEach(function () {
      if (other) disconnectOther(other);
      other = undefined;
    });

    it("waits for them to come on the board, then follows them", async function () {
      this.timeout(60000);
      await login(OPERATOR, { puzzle: puzzleId });
      await open(puzzleBoard);

      // Asked before they're there, as when the board has just woken
      await fromJollyRoger({ t: "follow", user: SECOND.user });
      assert.notExists(screen.queryByText(`Following ${SECOND.name}`));

      other = await connectOther(SECOND, { puzzle: puzzleId });
      await other.call(setWhiteboardLive.name, {
        boardId: puzzleBoard,
        cursor: null,
        drag: null,
        stroke: null,
        selection: null,
        editing: null,
        view: { x: 400, y: 300, zoom: 1 },
      });
      await screen.findByText(
        `Following ${SECOND.name}`,
        {},
        { timeout: 10000 },
      );
    });

    it("ignores a follow from anywhere but Jolly Roger", async function () {
      this.timeout(60000);
      await login(OPERATOR, { puzzle: puzzleId });
      await open(puzzleBoard);
      other = await connectOther(SECOND, { puzzle: puzzleId });
      await other.call(setWhiteboardLive.name, {
        boardId: puzzleBoard,
        cursor: null,
        drag: null,
        stroke: null,
        selection: null,
        editing: null,
        view: { x: 400, y: 300, zoom: 1 },
      });
      await act(() => {
        window.dispatchEvent(
          new MessageEvent("message", {
            data: { t: "follow", user: SECOND.user },
            origin: "https://elsewhere.example",
          }),
        );
      });
      await new Promise((resolve) => setTimeout(resolve, 1000));
      await settle();
      assert.notExists(screen.queryByText(`Following ${SECOND.name}`));
      await waitFor(() =>
        assert.exists(screen.getByRole("button", { name: /^Draw/ })),
      );
    });
  });
});
