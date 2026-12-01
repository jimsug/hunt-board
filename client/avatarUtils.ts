// Jolly Roger's client/avatarUtils.ts, cut down to the url: the board shows
// custom avatars but doesn't upload them.
export function getCustomAvatarUrl(
  urlPrefix: string | undefined,
  userId: string | undefined,
  customAvatar: string | undefined,
): string | undefined {
  if (!urlPrefix || !userId || !customAvatar) {
    return undefined;
  }
  return `${urlPrefix}/users/${userId}/${customAvatar}`;
}
