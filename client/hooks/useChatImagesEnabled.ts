import { useTracker, welcome } from "client/store";

// Whether the server has somewhere to store images, as the welcome says
export default function useChatImagesEnabled(): boolean {
  return useTracker(() => welcome.get()?.imagesEnabled ?? false, []);
}

// Whether comments can have images: the bucket has to be Jolly Roger's too,
// since comments live there
export function useCommentImagesEnabled(): boolean {
  return useTracker(() => welcome.get()?.commentImagesEnabled ?? false, []);
}
