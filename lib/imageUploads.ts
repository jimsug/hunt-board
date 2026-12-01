// The most an uploaded image can be, as Jolly Roger's lib/imageUploads.ts
// has it. The upload policy the server hands out refuses anything bigger,
// and the browser checks first so it can say why.
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
