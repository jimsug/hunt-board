import { setCommentsViaJollyRoger } from "../commentBackend";
import type { Config } from "../config";
import { setJrClient } from "../jrCalls";
import Logger from "../logger";
import type { CommentFeeds } from "./comments";
import { startCommentFeeds } from "./comments";
import { DdpClient } from "./ddp";
import type { HuntFeeds } from "./hunts";
import { startHuntFeeds } from "./hunts";
import type { PeopleFeeds } from "./people";
import { startPeopleFeeds } from "./people";

// The feed as the process runs it: a DDP client on Jolly Roger's websocket
// logged in as the service account, with the hunt feed (puzzles and tags)
// and the people feed (people, presence, settings) on top. The resume
// token the first login hands back is what reconnects use, so the password
// is only sent when there's no token or the token has gone stale.

export interface Feed {
  client: DdpClient;
  hunts: HuntFeeds;
  people: PeopleFeeds;
  comments: CommentFeeds;
  stop(): Promise<void>;
}

export interface FeedOptions {
  minBackoffMs?: number;
  maxBackoffMs?: number;
  pingIntervalMs?: number;
}

// Meteor's DDP endpoint is the app's origin with /websocket
export const ddpUrl = (jrUrl: string) =>
  `${jrUrl.replace(/^http/, "ws")}/websocket`;

export function startFeed(config: Config, options: FeedOptions = {}): Feed {
  const client = new DdpClient({
    url: ddpUrl(config.jrUrl),
    credentials: {
      token: config.feed.token,
      email: config.feed.email,
      password: config.feed.password,
    },
    ...options,
  });
  client.onLogin(({ id }) => {
    Logger.info("Logged in to Jolly Roger", { user: id });
  });
  client.onDisconnected(() => {
    Logger.warn("Lost the connection to Jolly Roger; reconnecting");
  });
  const hunts = startHuntFeeds({ client });
  const people = startPeopleFeeds({ client });
  // Comments live in Jolly Roger: calls go there over this connection, and
  // the boards' chats come back over it
  const comments = startCommentFeeds({ client });
  setJrClient(client);
  setCommentsViaJollyRoger(true);
  client.connect();
  return {
    client,
    hunts,
    people,
    comments,
    async stop() {
      setCommentsViaJollyRoger(false);
      setJrClient(undefined);
      await comments.stop();
      people.stop();
      await hunts.stop();
      client.close();
    },
  };
}
