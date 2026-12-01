import { describe, it } from "bun:test";
import { assert } from "chai";
import { commentWriteBusy, sendCommentWrite } from "client/commentWrites";
import { ServiceError } from "lib/compat/error";
import { JR_UNREACHABLE } from "lib/protocol";
import { COMMENT_SEND_ATTEMPTS } from "lib/whiteboard/limits";

// A tab's comment writes: one at a time, retried a few times only when Jolly
// Roger couldn't be reached.

const noWait = () => Promise.resolve();

describe("comment writes", () => {
  it("tries a write that couldn't reach Jolly Roger a few times, then gives up", async () => {
    let tries = 0;
    const waits: number[] = [];
    const error = await sendCommentWrite(
      () => {
        tries += 1;
        return Promise.reject(new ServiceError(503, JR_UNREACHABLE));
      },
      {
        wait: (ms) => {
          waits.push(ms);
          return Promise.resolve();
        },
      },
    ).catch((e: ServiceError) => e);
    assert.equal(tries, COMMENT_SEND_ATTEMPTS);
    assert.equal((error as ServiceError).error, 503);
    assert.deepEqual(
      waits,
      waits.map((_, i) => waits[0]! * 2 ** i),
      "Each wait twice the last",
    );
    assert.isFalse(commentWriteBusy.peek());
  });

  it("doesn't retry when the board's own socket is down", async () => {
    let tries = 0;
    await sendCommentWrite(
      () => {
        tries += 1;
        return Promise.reject(new ServiceError(503, "Not connected"));
      },
      { wait: noWait },
    ).catch(() => {});
    assert.equal(tries, 1);
  });

  it("stops at a refusal, and succeeds once it gets through", async () => {
    let tries = 0;
    await sendCommentWrite(
      () => {
        tries += 1;
        return Promise.reject(new ServiceError(403, "Not allowed"));
      },
      { wait: noWait },
    ).catch(() => {});
    assert.equal(tries, 1);

    tries = 0;
    const answer = await sendCommentWrite(
      () => {
        tries += 1;
        return tries < 2
          ? Promise.reject(new ServiceError(503, JR_UNREACHABLE))
          : Promise.resolve("sent");
      },
      { wait: noWait },
    );
    assert.equal(answer, "sent");
  });

  it("sends one at a time", async () => {
    let release!: () => void;
    const first = sendCommentWrite(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    assert.isTrue(commentWriteBusy.peek());
    const second = await sendCommentWrite(() => Promise.resolve()).catch(
      (e: ServiceError) => e,
    );
    assert.equal((second as ServiceError).error, 429);
    release();
    await first;
    assert.isFalse(commentWriteBusy.peek());
  });
});
