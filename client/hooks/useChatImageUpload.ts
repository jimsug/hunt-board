import type { FancyEditorHandle } from "client/components/FancyEditor";
import type { ChatImageUploadFailure } from "client/uploadChatImage";
import uploadChatImage from "client/uploadChatImage";
import { Random } from "lib/compat/random";
import type React from "react";
import { useCallback, useEffect, useRef } from "react";

// Uploads an image into a chat editor, as chat and whiteboard comments do: a
// placeholder goes in at once, the image is uploaded, and the placeholder
// becomes the image (or is marked as failed, with onFailed told why). Each
// caller shows the failure its own way.
export default function useChatImageUpload(
  editorRef: React.RefObject<FancyEditorHandle | null>,
  onFailed: (failure: ChatImageUploadFailure) => void,
) {
  const onFailedRef = useRef(onFailed);
  useEffect(() => {
    onFailedRef.current = onFailed;
  }, [onFailed]);

  return useCallback(
    (file: File) => {
      const tempId = Random.id();
      editorRef.current?.insertImage("", tempId, "loading");
      uploadChatImage(
        file,
        (url) => {
          editorRef.current?.replaceImage(url, tempId, "success");
        },
        (failure) => {
          editorRef.current?.replaceImage("", tempId, "error");
          onFailedRef.current(failure);
        },
      );
    },
    [editorRef],
  );
}
