/**
 * Zero-dependency ISO/IEC 18004 QR Code Matrix Generator (Byte Mode, ECC Level L, Versions 1–8).
 * Supports UTF-8 URLs up to 192 bytes — ideal for offline Canvas rendering on Xuan-paper posters!
 */

interface VersionSpec {
  totalCodewords: number;
  ecCodewordsPerBlock: number;
  dataBlocks: number[];
  alignmentCenters: number[];
}

// ISO/IEC 18004 Table 7 & Annex E (ECC Level L, Versions 1..8)
const VERSION_SPECS: Record<number, VersionSpec> = {
  1: { totalCodewords: 26, ecCodewordsPerBlock: 7, dataBlocks: [19], alignmentCenters: [] },
  2: { totalCodewords: 44, ecCodewordsPerBlock: 10, dataBlocks: [34], alignmentCenters: [6, 18] },
  3: { totalCodewords: 70, ecCodewordsPerBlock: 15, dataBlocks: [55], alignmentCenters: [6, 22] },
  4: { totalCodewords: 100, ecCodewordsPerBlock: 20, dataBlocks: [80], alignmentCenters: [6, 26] },
  5: { totalCodewords: 134, ecCodewordsPerBlock: 26, dataBlocks: [108], alignmentCenters: [6, 30] },
  6: { totalCodewords: 172, ecCodewordsPerBlock: 18, dataBlocks: [68, 68], alignmentCenters: [6, 34] },
  7: { totalCodewords: 196, ecCodewordsPerBlock: 20, dataBlocks: [78, 78], alignmentCenters: [6, 22, 38] },
  8: { totalCodewords: 242, ecCodewordsPerBlock: 24, dataBlocks: [97, 97], alignmentCenters: [6, 24, 42] },
};

// Precompute GF(256) log/exp tables over primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11D)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_EXP[i + 255] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function buildGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], root);
    }
    poly = next;
  }
  return poly;
}

function computeReedSolomonEC(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = buildGeneratorPoly(ecCount);
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j++) {
        rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return rem;
}

function computeFormatBits(eclBits: number, mask: number): number {
  const data = (eclBits << 3) | mask;
  let rem = data << 10;
  for (let i = 14; i >= 10; i--) {
    if ((rem >> i) & 1) {
      rem ^= 0x537 << (i - 10);
    }
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function computeVersionBits(version: number): number {
  let rem = version << 12;
  for (let i = 17; i >= 12; i--) {
    if ((rem >> i) & 1) {
      rem ^= 0x1f25 << (i - 12);
    }
  }
  return (version << 12) | rem;
}

function evaluateMaskCondition(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0:
      return (r + c) % 2 === 0;
    case 1:
      return r % 2 === 0;
    case 2:
      return c % 3 === 0;
    case 3:
      return (r + c) % 3 === 0;
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default:
      return false;
  }
}

function computePenaltyScore(modules: Uint8Array, size: number): number {
  let score = 0;

  // Rule 1: >= 5 consecutive same-color modules in row or column
  for (let r = 0; r < size; r++) {
    let runColor = modules[r * size];
    let runLen = 1;
    for (let c = 1; c < size; c++) {
      const v = modules[r * size + c];
      if (v === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) score += 3 + (runLen - 5);
        runColor = v;
        runLen = 1;
      }
    }
    if (runLen >= 5) score += 3 + (runLen - 5);
  }
  for (let c = 0; c < size; c++) {
    let runColor = modules[c];
    let runLen = 1;
    for (let r = 1; r < size; r++) {
      const v = modules[r * size + c];
      if (v === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) score += 3 + (runLen - 5);
        runColor = v;
        runLen = 1;
      }
    }
    if (runLen >= 5) score += 3 + (runLen - 5);
  }

  // Rule 2: 2x2 blocks of same color
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = modules[r * size + c];
      if (
        v === modules[r * size + c + 1] &&
        v === modules[(r + 1) * size + c] &&
        v === modules[(r + 1) * size + c + 1]
      ) {
        score += 3;
      }
    }
  }

  // Rule 3: Finder-like 1:1:3:1:1 patterns with 4 light modules on either side
  const matchFinderLike = (getCell: (i: number) => number) => {
    for (let i = 0; i <= size - 11; i++) {
      const p1 =
        getCell(i) === 1 &&
        getCell(i + 1) === 0 &&
        getCell(i + 2) === 1 &&
        getCell(i + 3) === 1 &&
        getCell(i + 4) === 1 &&
        getCell(i + 5) === 0 &&
        getCell(i + 6) === 1 &&
        getCell(i + 7) === 0 &&
        getCell(i + 8) === 0 &&
        getCell(i + 9) === 0 &&
        getCell(i + 10) === 0;
      const p2 =
        getCell(i) === 0 &&
        getCell(i + 1) === 0 &&
        getCell(i + 2) === 0 &&
        getCell(i + 3) === 0 &&
        getCell(i + 4) === 1 &&
        getCell(i + 5) === 0 &&
        getCell(i + 6) === 1 &&
        getCell(i + 7) === 1 &&
        getCell(i + 8) === 1 &&
        getCell(i + 9) === 0 &&
        getCell(i + 10) === 1;
      if (p1 || p2) score += 40;
    }
  };
  for (let r = 0; r < size; r++) matchFinderLike((c) => modules[r * size + c]);
  for (let c = 0; c < size; c++) matchFinderLike((r) => modules[r * size + c]);

  // Rule 4: Dark/light balance
  let darkCount = 0;
  for (let i = 0; i < modules.length; i++) darkCount += modules[i];
  const pct = (darkCount * 100) / (size * size);
  const stepsFrom50 = Math.floor(Math.abs(pct - 50) / 5);
  score += stepsFrom50 * 10;

  return score;
}

export interface QrMatrix {
  size: number;
  modules: Uint8Array;
}

export function encodeQrMatrix(text: string): QrMatrix {
  const bytes = new TextEncoder().encode(text);

  // Pick smallest QR version (1..8) whose Byte-mode capacity fits `bytes.length`
  let version = 0;
  for (let v = 1; v <= 8; v++) {
    const spec = VERSION_SPECS[v];
    const totalDataBytes = spec.dataBlocks.reduce((a, b) => a + b, 0);
    // 4-bit mode (0100) + 8-bit char count = 12 bits -> capacity is totalDataBytes - 2
    if (bytes.length <= totalDataBytes - 2) {
      version = v;
      break;
    }
  }
  if (version === 0) {
    // Graceful truncation fallback if URL ever exceeds 190 bytes
    return encodeQrMatrix(text.slice(0, 185));
  }

  const spec = VERSION_SPECS[version];
  const totalDataBytes = spec.dataBlocks.reduce((a, b) => a + b, 0);

  // 1. Build bit buffer: Mode 0100 (Byte) + 8-bit length + payload + terminator + 0xEC/0x11 pad
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) {
      bits.push((val >> i) & 1);
    }
  };

  pushBits(0b0100, 4);
  pushBits(bytes.length, 8);
  for (let i = 0; i < bytes.length; i++) {
    pushBits(bytes[i], 8);
  }

  const maxDataBits = totalDataBytes * 8;
  const termLen = Math.min(4, maxDataBits - bits.length);
  for (let i = 0; i < termLen; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataWords = new Uint8Array(totalDataBytes);
  let byteIdx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
    dataWords[byteIdx++] = b;
  }
  const padBytes = [0xec, 0x11];
  let padToggle = 0;
  while (byteIdx < totalDataBytes) {
    dataWords[byteIdx++] = padBytes[padToggle++ % 2];
  }

  // 2. Split into blocks, compute Reed-Solomon EC, and interleave
  const blocksData: Uint8Array[] = [];
  const blocksEc: Uint8Array[] = [];
  let offset = 0;
  for (const blkLen of spec.dataBlocks) {
    const slice = dataWords.slice(offset, offset + blkLen);
    offset += blkLen;
    blocksData.push(slice);
    blocksEc.push(computeReedSolomonEC(slice, spec.ecCodewordsPerBlock));
  }

  const finalCodewords: number[] = [];
  const maxBlkLen = Math.max(...spec.dataBlocks);
  for (let i = 0; i < maxBlkLen; i++) {
    for (const blk of blocksData) {
      if (i < blk.length) finalCodewords.push(blk[i]);
    }
  }
  for (let i = 0; i < spec.ecCodewordsPerBlock; i++) {
    for (const ec of blocksEc) {
      finalCodewords.push(ec[i]);
    }
  }

  // 3. Construct base QR grid & function-module reservation map
  const size = version * 4 + 17;
  const baseModules = new Uint8Array(size * size);
  const isFunction = new Uint8Array(size * size);

  const setFunc = (r: number, c: number, dark: boolean) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    baseModules[r * size + c] = dark ? 1 : 0;
    isFunction[r * size + c] = 1;
  };

  // Finder patterns + 1-module white separators at 3 corners
  const placeFinder = (topR: number, leftC: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = topR + dr;
        const c = leftC + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const inOuter =
          dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6 &&
          (dr === 0 || dr === 6 || dc === 0 || dc === 6);
        const inCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFunc(r, c, inOuter || inCenter);
      }
    }
  };
  placeFinder(0, 0);
  placeFinder(0, size - 7);
  placeFinder(size - 7, 0);

  // Timing patterns (row 6 & col 6)
  for (let i = 8; i < size - 8; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // Alignment patterns (5x5)
  const centers = spec.alignmentCenters;
  for (const cr of centers) {
    for (const cc of centers) {
      if (
        (cr <= 8 && cc <= 8) ||
        (cr <= 8 && cc >= size - 9) ||
        (cr >= size - 9 && cc <= 8)
      ) {
        continue;
      }
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFunc(cr + dr, cc + dc, dist !== 1);
        }
      }
    }
  }

  // Always-dark module & reserve format info slots
  setFunc(size - 8, 8, true);
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      if (!isFunction[8 * size + i]) setFunc(8, i, false);
      if (!isFunction[i * size + 8]) setFunc(i, 8, false);
    }
  }
  for (let i = 0; i < 8; i++) {
    if (!isFunction[8 * size + (size - 1 - i)]) setFunc(8, size - 1 - i, false);
    if (i < 7 && !isFunction[(size - 1 - i) * size + 8]) {
      setFunc(size - 1 - i, 8, false);
    }
  }

  // Version info blocks (for version >= 7)
  if (version >= 7) {
    const vBits = computeVersionBits(version);
    for (let i = 0; i < 18; i++) {
      const bit = ((vBits >> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      setFunc(a, b, bit);
      setFunc(b, a, bit);
    }
  }

  // 4. Zigzag placement of interleaved data + EC bits
  let bitCursor = 0;
  const totalBits = finalCodewords.length * 8;
  let upward = true;

  for (let rightCol = size - 1; rightCol >= 1; rightCol -= 2) {
    if (rightCol === 6) rightCol = 5; // Skip vertical timing column
    for (let vert = 0; vert < size; vert++) {
      const r = upward ? size - 1 - vert : vert;
      for (let dc = 0; dc < 2; dc++) {
        const c = rightCol - dc;
        if (isFunction[r * size + c]) continue;
        let dark = false;
        if (bitCursor < totalBits) {
          const w = finalCodewords[bitCursor >> 3];
          dark = ((w >> (7 - (bitCursor & 7))) & 1) === 1;
          bitCursor++;
        }
        baseModules[r * size + c] = dark ? 1 : 0;
      }
    }
    upward = !upward;
  }

  // 5. Write format bits helper (Level L = 0b01)
  const writeFormatInfo = (grid: Uint8Array, mask: number) => {
    const fBits = computeFormatBits(0b01, mask);
    const bit = (idx: number) => (fBits >> idx) & 1;

    // Top-left copy (MSB 14 -> LSB 0)
    const tlCoords: [number, number][] = [
      [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
      [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
    ];
    for (let i = 0; i < 15; i++) {
      const [r, c] = tlCoords[i];
      grid[r * size + c] = bit(14 - i);
    }

    // Bottom-left (bits 14..8) + Top-right (bits 7..0)
    for (let i = 0; i < 7; i++) {
      grid[(size - 1 - i) * size + 8] = bit(14 - i);
    }
    for (let i = 0; i < 8; i++) {
      grid[8 * size + (size - 8 + i)] = bit(7 - i);
    }
  };

  // 6. Evaluate all 8 masks & pick lowest ISO penalty score
  let bestMask = 0;
  let bestScore = Infinity;
  let bestGrid = baseModules;

  for (let mask = 0; mask < 8; mask++) {
    const candidate = new Uint8Array(baseModules);
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (!isFunction[r * size + c] && evaluateMaskCondition(mask, r, c)) {
          candidate[r * size + c] ^= 1;
        }
      }
    }
    writeFormatInfo(candidate, mask);
    const penalty = computePenaltyScore(candidate, size);
    if (penalty < bestScore) {
      bestScore = penalty;
      bestMask = mask;
      bestGrid = candidate;
    }
  }
  void bestMask;

  return { size, modules: bestGrid };
}

/**
 * Draws a crisp, scanner-friendly QR code card onto a 2D Canvas context.
 */
export function drawQrCodeOnCanvas(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  boxSize: number,
  darkColor = '#231815',
  borderColor = 'rgba(158, 35, 24, 0.35)'
): void {
  const qr = encodeQrMatrix(text);
  const quiet = 3;
  const totalCells = qr.size + quiet * 2;
  const cellPx = boxSize / totalCells;

  ctx.save();
  // Pure white high-contrast background for 100% instant WeChat / camera recognition
  ctx.fillStyle = '#FFFFFF';
  ctx.strokeStyle = borderColor;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.roundRect(x, y, boxSize, boxSize, 8);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = darkColor;
  for (let r = 0; r < qr.size; r++) {
    for (let c = 0; c < qr.size; c++) {
      if (qr.modules[r * qr.size + c]) {
        const mx = x + (c + quiet) * cellPx;
        const my = y + (r + quiet) * cellPx;
        ctx.fillRect(mx, my, Math.ceil(cellPx * 100) / 100 + 0.15, Math.ceil(cellPx * 100) / 100 + 0.15);
      }
    }
  }
  ctx.restore();
}
