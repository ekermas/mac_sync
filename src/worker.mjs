import jsQR from 'jsqr';
self.onmessage = ({ data: { image, width } }) => {
  const gray = new Uint8ClampedArray(image.length);
  const packets = [];
  try {
    for (const c of [1, 0, 2]) {
      for (let j = 0; j < gray.length; j += 4) gray[j] = gray[j + 1] = gray[j + 2] = image[j + c];
      const hit = jsQR(gray, width, width, { inversionAttempts: 'dontInvert' });
      if (hit?.binaryData) packets.push(Uint8Array.from(hit.binaryData));
    }
  } finally {
    postMessage(packets);
  }
};
