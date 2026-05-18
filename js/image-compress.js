/**
 * Kompresja obrazu client-side (Canvas API).
 * Skaluje do maxDim px na dluzszym boku, konwertuje do JPEG.
 * Pliki nie-obrazowe (PDF etc.) zwraca bez zmian.
 */
export async function compressImage(file, { maxDim = 1200, quality = 0.7 } = {}) {
  if (!file.type.startsWith("image/")) return file;

  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);

      let { width, height } = img;

      // Skaluj proporcjonalnie
      if (width > maxDim || height > maxDim) {
        if (width > height) {
          height = Math.round(height * (maxDim / width));
          width = maxDim;
        } else {
          width = Math.round(width * (maxDim / height));
          height = maxDim;
        }
      }

      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0, width, height);

      canvas.toBlob(
        (blob) => {
          if (!blob) return reject(new Error("Compression failed"));
          const compressed = new File([blob], file.name?.replace(/\.[^.]+$/, ".jpg") || "photo.jpg", {
            type: "image/jpeg",
          });
          resolve(compressed);
        },
        "image/jpeg",
        quality,
      );
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(file); // fallback: zwroc oryginal
    };
    img.src = url;
  });
}
