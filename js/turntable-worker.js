/* BioBuzz turntable: frame decoder
   -----------------------------------------------------------------------------
   Fetches a frame and decodes it into an ImageBitmap on this worker's thread, at
   the size the page draws it, then hands the bitmap over (transferred, not
   copied). The page's main thread never decodes a frame, so scrolling and the
   turntable's own animation are not interrupted while frames load.

   In:  { id, url, width, height }   width 0 keeps the file's own size
   Out: { id, bitmap } or { id, error }
   ----------------------------------------------------------------------------- */
self.onmessage = async ({ data }) => {
  const { id, url, width, height } = data;
  try {
    const response = await fetch(url, { priority: 'low' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const blob = await response.blob();
    let bitmap;
    if (width) {
      try {
        bitmap = await createImageBitmap(blob, { resizeWidth: width, resizeHeight: height, resizeQuality: 'high' });
      } catch {
        bitmap = await createImageBitmap(blob); // engines without resize options
      }
    } else {
      bitmap = await createImageBitmap(blob);
    }
    self.postMessage({ id, bitmap }, [bitmap]);
  } catch (error) {
    self.postMessage({ id, error: String(error) });
  }
};
