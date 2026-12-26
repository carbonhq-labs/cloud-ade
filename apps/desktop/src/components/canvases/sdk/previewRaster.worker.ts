type Raster = { source: Blob; width: number; height: number };

self.onmessage = async ({ data }: MessageEvent<Raster>) => {
  const { source, width, height } = data;
  try {
    const image = await createImageBitmap(source, {
      resizeWidth: width, resizeHeight: height, resizeQuality: "high",
    });
    self.postMessage(image, { transfer: [image] });
  } catch {
    self.postMessage(null);
  }
};
