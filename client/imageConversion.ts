// Turning an image the bucket won't take as it is into a PNG, as Jolly
// Roger's InsertImage does: PNG, JPEG and GIF go as they are, anything else
// the browser can draw goes through a canvas.

export class InvalidImage extends Error {}

const DIRECTLY_SUPPORTED_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
]);

const DIRECTLY_SUPPORTED_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif"]);

export const isDirectlySupported = (file: File): boolean => {
  if (file.type) {
    return DIRECTLY_SUPPORTED_MIME_TYPES.has(file.type.toLowerCase());
  }
  const ext = file.name.split(".").pop()?.toLowerCase();
  return DIRECTLY_SUPPORTED_EXTENSIONS.has(ext ?? "");
};

export const convertImageToPng = async (file: File): Promise<File> => {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.addEventListener("load", () => resolve(image));
      image.addEventListener("error", () =>
        reject(
          new InvalidImage(
            "This image format is not supported by your browser for conversion. Please use PNG, JPG, or GIF.",
          ),
        ),
      );
      image.src = url;
    });

    if (img.naturalWidth === 0 || img.naturalHeight === 0) {
      throw new InvalidImage("Image dimensions must be greater than zero.");
    }

    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new InvalidImage("Failed to get canvas 2D context.");
    }
    ctx.drawImage(img, 0, 0);

    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((b) => {
        if (b) {
          resolve(b);
        } else {
          reject(new InvalidImage("Failed to convert image to PNG."));
        }
      }, "image/png");
    });

    const baseName = file.name.replace(/\.[^./\\]+$/, "");
    const newFilename = `${baseName}.png`;
    return new File([blob], newFilename, { type: "image/png" });
  } finally {
    URL.revokeObjectURL(url);
  }
};
