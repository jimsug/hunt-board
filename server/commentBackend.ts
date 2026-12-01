// Where a board's comments are written: in Jolly Roger (the feed's on, and
// the service passes each call on), or here in BoardComments (no feed:
// tests, a deployment without Jolly Roger). Set once at start.

let viaJollyRoger = false;

export function setCommentsViaJollyRoger(on: boolean) {
  viaJollyRoger = on;
}

export const commentsViaJollyRoger = () => viaJollyRoger;
