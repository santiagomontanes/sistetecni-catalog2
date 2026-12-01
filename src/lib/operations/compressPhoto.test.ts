import test from "node:test";
import assert from "node:assert/strict";
import { needsCompression, scaledSize, PHOTO_MAX_SIDE } from "./compressPhoto";
test("compresión de fotos: solo si pesa o mide de más, y conserva la proporción", () => {
  assert.deepEqual(scaledSize(4000, 3000), { width: PHOTO_MAX_SIDE, height: 1920 });
  assert.deepEqual(scaledSize(3000, 4000), { width: 1920, height: PHOTO_MAX_SIDE });
  assert.deepEqual(scaledSize(1280, 720), { width: 1280, height: 720 }, "no agranda");
  assert.equal(needsCompression(500_000, 1280, 720), false);
  assert.equal(needsCompression(3_000_000, 1280, 720), true);
  assert.equal(needsCompression(400_000, 4000, 3000), true);
});
