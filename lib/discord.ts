import type { DiscordAccountType } from "./models/DiscordAccount";

// Jolly Roger's lib/discord.ts, cut down to the avatar url and the name.

// If size is not a supported resolution, returns the next supported size up (or the max size)
function getAvatarCdnUrl(
  da?: DiscordAccountType,
  size = 128,
): string | undefined {
  if (da?.avatar) {
    const supportedSizes = [
      16, 20, 32, 40, 60, 64, 80, 100, 128, 160, 256, 320, 512,
    ];
    const maxSize = supportedSizes.at(-1)!;
    const requestSize = supportedSizes.find((s) => s >= size) ?? maxSize;
    return `https://cdn.discordapp.com/avatars/${da.id}/${da.avatar}.png?size=${requestSize}`;
  } else {
    return undefined;
  }
}

function formatDiscordName(da?: DiscordAccountType): string | undefined {
  return da?.username;
}

export { formatDiscordName, getAvatarCdnUrl };
