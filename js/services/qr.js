/**
 * services/qr.js — генератор QR Code Model 2 без внешних зависимостей.
 *
 * Поддержка: byte mode, версии 1–10, уровень коррекции L, фиксированная
 * маска 2. Ссылки `#share=` длинные (~12 тыс. символов), поэтому лимит —
 * 271 байт (версия 10): всё, что не влезает, QR не строится и вызывающий
 * код показывает предупреждение.
 *
 * Состав: поле Галуа GF(256) (полином 0x11D), собственный Рид–Соломон,
 * BCH-строки формата и версии, размещение по спирали и маска. Итог —
 * булева матрица модулей для отрисовки на <canvas> (модуль services/share.js).
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});

  /** Максимальная версия матрицы (10 → 57×57 модулей). */
  const MAX_VERSION = 10;

  /** Ёмкость byte mode при уровне L, байт: индекс = версия − 1. */
  const CAPACITY_L = [17, 32, 53, 78, 106, 134, 154, 192, 230, 271];

  /**
   * Блоки Рида–Соломона, уровень L: [всего слов данных, слов ЕСС на блок,
   * коротких блоков, длина короткого, длинных блоков, длина длинного].
   */
  const RS_BLOCKS_L = [
    [19, 7, 1, 19, 0, 0],    // версия 1
    [34, 10, 1, 34, 0, 0],   // версия 2
    [55, 15, 1, 55, 0, 0],   // версия 3
    [80, 20, 1, 80, 0, 0],   // версия 4
    [108, 26, 1, 108, 0, 0], // версия 5
    [136, 18, 2, 68, 0, 0],  // версия 6
    [156, 20, 2, 78, 0, 0],  // версия 7
    [194, 24, 2, 97, 0, 0],  // версия 8
    [232, 30, 2, 116, 0, 0], // версия 9
    [274, 18, 2, 68, 2, 69], // версия 10
  ];

  /** Координаты alignment-паттернов (строка и столбец одновременно). */
  const ALIGNMENT = [
    [],           // версия 1
    [6, 18],      // версия 2
    [6, 22],      // версия 3
    [6, 26],      // версия 4
    [6, 30],      // версия 5
    [6, 34],      // версия 6
    [6, 22, 38],  // версия 7
    [6, 24, 42],  // версия 8
    [6, 26, 46],  // версия 9
    [6, 28, 50],  // версия 10
  ];

  /* ------------------------------------------------------------------------
     Поле Галуа GF(256) с образующим полиномом 0x11D
     ------------------------------------------------------------------------ */

  const EXP = new Array(512);
  const LOG = new Array(256);
  (function initGaloisField() {
    let value = 1;
    for (let i = 0; i < 255; i += 1) {
      EXP[i] = value;
      LOG[value] = i;
      value <<= 1;
      if (value & 0x100) value ^= 0x11d;
    }
    for (let i = 255; i < 512; i += 1) EXP[i] = EXP[i - 255];
  })();

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return EXP[LOG[a] + LOG[b]];
  }

  /* ------------------------------------------------------------------------
     Рид–Соломон (собственный, по GF(256))
     ------------------------------------------------------------------------ */

  /** Генераторный полином степени count (коэффициенты от старшей). */
  function rsGenerator(count) {
    const poly = new Array(count).fill(0);
    poly[count - 1] = 1;
    let root = 1; // α^0
    for (let i = 0; i < count; i += 1) {
      // poly *= (x + α^i)
      for (let j = 0; j < count; j += 1) {
        poly[j] = gfMul(poly[j], root);
        if (j + 1 < count) poly[j] ^= poly[j + 1];
      }
      root = gfMul(root, 2);
    }
    return poly;
  }

  /** Остаток деления блока данных на генераторный полином. */
  function rsRemainder(data, divisor) {
    const result = new Array(divisor.length).fill(0);
    data.forEach(function (byte) {
      const factor = byte ^ result.shift();
      result.push(0);
      for (let i = 0; i < divisor.length; i += 1) {
        result[i] ^= gfMul(divisor[i], factor);
      }
    });
    return result;
  }

  /* ------------------------------------------------------------------------
     Битовый поток и кодирование
     ------------------------------------------------------------------------ */

  function BitBuffer() {
    this.bits = [];
  }

  BitBuffer.prototype.append = function (value, length) {
    for (let i = length - 1; i >= 0; i -= 1) {
      this.bits.push((value >>> i) & 1);
    }
  };

  /** Текст → байты UTF-8. */
  function utf8Bytes(text) {
    if (typeof global.TextEncoder === "function") {
      return new global.TextEncoder().encode(String(text));
    }
    const binary = unescape(encodeURIComponent(String(text)));
    const bytes = new Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i) & 0xff;
    return bytes;
  }

  /** Число бит счётчика символов byte mode: 8 до версии 9, дальше 16. */
  function charCountBits(version) {
    return version <= 9 ? 8 : 16;
  }

  /** Заголовок byte mode + байты данных. */
  function dataBits(bytes, version) {
    const buffer = new BitBuffer();
    buffer.append(4, 4); // индикатор режима byte
    buffer.append(bytes.length, charCountBits(version));
    for (let i = 0; i < bytes.length; i += 1) buffer.append(bytes[i], 8);
    return buffer.bits;
  }

  /** Терминатор, выравнивание до байта, заполнение 0xEC/0x11. */
  function padBits(bits, capacityBytes) {
    const targetBits = capacityBytes * 8;
    for (let i = 0; i < 4 && bits.length < targetBits; i += 1) bits.push(0);
    while (bits.length % 8 !== 0 && bits.length < targetBits) bits.push(0);
    const padBytes = [0xec, 0x11];
    let padIndex = 0;
    while (bits.length < targetBits) {
      const byte = padBytes[padIndex % 2];
      for (let i = 7; i >= 0; i -= 1) bits.push((byte >>> i) & 1);
      padIndex += 1;
    }
  }

  function bitsToBytes(bits) {
    const bytes = [];
    for (let i = 0; i < bits.length; i += 8) {
      let byte = 0;
      for (let j = 0; j < 8; j += 1) byte = (byte << 1) | bits[i + j];
      bytes.push(byte);
    }
    return bytes;
  }

  /** Данные блоков + ЕСС, чередование по байту. */
  function interleave(bytes, version) {
    const spec = RS_BLOCKS_L[version - 1];
    const totalData = spec[0];
    const eccPerBlock = spec[1];
    const shortBlocks = spec[2];
    const shortLen = spec[3];
    const longBlocks = spec[4];
    const longLen = spec[5];
    const blockCount = shortBlocks + longBlocks;

    const dataBlocks = [];
    const eccBlocks = [];
    let offset = 0;
    for (let i = 0; i < blockCount; i += 1) {
      const length = i < shortBlocks ? shortLen : longLen;
      const block = bytes.slice(offset, offset + length);
      offset += length;
      dataBlocks.push(block);
      eccBlocks.push(rsRemainder(block, rsGenerator(eccPerBlock)));
    }

    const finalBytes = [];
    for (let i = 0; i < longLen; i += 1) {
      dataBlocks.forEach(function (block) {
        if (i < block.length) finalBytes.push(block[i]);
      });
    }
    for (let i = 0; i < eccPerBlock; i += 1) {
      eccBlocks.forEach(function (block) {
        finalBytes.push(block[i]);
      });
    }
    return finalBytes;
  }

  /* ------------------------------------------------------------------------
     Строки формата и версии (BCH)
     ------------------------------------------------------------------------ */

  /** 15 бит формата: уровень L (01) + маска 2, генератор 0x537, XOR 0x5412. */
  function formatBitsL() {
    const data = (1 << 3) | 2;
    let rem = data;
    for (let i = 0; i < 10; i += 1) {
      rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    }
    return ((data << 10) | rem) ^ 0x5412;
  }

  /** 18 бит версии (нужна с 7-й), генератор 0x1F25. */
  function versionBits(version) {
    let rem = version;
    for (let i = 0; i < 12; i += 1) {
      rem = (rem << 1) ^ ((rem >>> 11) * 0x1F25);
    }
    return (version << 12) | rem;
  }

  /* ------------------------------------------------------------------------
     Матрица модулей
     ------------------------------------------------------------------------ */

  function buildMatrix(version, finalBytes) {
    const size = version * 4 + 17;
    const modules = [];
    const isFunction = [];
    for (let i = 0; i < size; i += 1) {
      modules.push(new Array(size).fill(false));
      isFunction.push(new Array(size).fill(false));
    }
    function setFunction(row, col, dark) {
      modules[row][col] = dark;
      isFunction[row][col] = true;
    }

    // Тайминг-паттерны (углы перекроют поисковые).
    for (let i = 0; i < size; i += 1) {
      setFunction(6, i, i % 2 === 0);
      setFunction(i, 6, i % 2 === 0);
    }

    // Поисковые паттерны с разделителями (максимум расстояния до центра).
    function drawFinder(centerRow, centerCol) {
      for (let dy = -4; dy <= 4; dy += 1) {
        for (let dx = -4; dx <= 4; dx += 1) {
          const row = centerRow + dy;
          const col = centerCol + dx;
          if (row >= 0 && row < size && col >= 0 && col < size) {
            const dist = Math.max(Math.abs(dy), Math.abs(dx));
            setFunction(row, col, dist !== 2 && dist !== 4);
          }
        }
      }
    }
    drawFinder(3, 3);
    drawFinder(3, size - 4);
    drawFinder(size - 4, 3);

    // Alignment-паттерны: все комбинации, кроме трёх углов с поисковыми.
    const coords = ALIGNMENT[version - 1];
    for (let i = 0; i < coords.length; i += 1) {
      for (let j = 0; j < coords.length; j += 1) {
        const centerRow = coords[i];
        const centerCol = coords[j];
        if (isFunction[centerRow][centerCol]) continue;
        for (let dy = -2; dy <= 2; dy += 1) {
          for (let dx = -2; dx <= 2; dx += 1) {
            const dist = Math.max(Math.abs(dy), Math.abs(dx));
            setFunction(centerRow + dy, centerCol + dx, dist !== 1);
          }
        }
      }
    }

    // Строка формата: две копии по 15 бит вокруг поисковых паттернов.
    const bits = formatBitsL();
    for (let i = 0; i <= 5; i += 1) setFunction(8, i, getBit(bits, i));
    setFunction(8, 7, getBit(bits, 6));
    setFunction(8, 8, getBit(bits, 7));
    setFunction(7, 8, getBit(bits, 8));
    for (let i = 9; i < 15; i += 1) setFunction(14 - i, 8, getBit(bits, i));
    for (let i = 0; i < 8; i += 1) setFunction(8, size - 1 - i, getBit(bits, i));
    for (let i = 8; i < 15; i += 1) setFunction(size - 15 + i, 8, getBit(bits, i));
    setFunction(8, size - 8, true); // постоянный тёмный модуль

    // Информация о версии (с 7-й): две копии 3×6.
    if (version >= 7) {
      const vbits = versionBits(version);
      for (let i = 0; i < 18; i += 1) {
        const dark = getBit(vbits, i);
        const a = size - 11 + (i % 3);
        const b = Math.floor(i / 3);
        setFunction(a, b, dark);
        setFunction(b, a, dark);
      }
    }

    // Данные по спирали снизу вверх парами столбцов, минуя столбец тайминга.
    const totalBits = finalBytes.length * 8;
    let bitIndex = 0;
    let col = size - 1;
    let upward = true;
    while (col > 0) {
      if (col === 6) col -= 1;
      for (let i = 0; i < size; i += 1) {
        const row = upward ? size - 1 - i : i;
        for (let c = col; c >= col - 1; c -= 1) {
          if (!isFunction[row][c]) {
            let dark = false;
            if (bitIndex < totalBits) {
              dark = getBit(finalBytes[bitIndex >>> 3], 7 - (bitIndex & 7));
              bitIndex += 1;
            }
            modules[row][c] = dark;
          }
        }
      }
      upward = !upward;
      col -= 2;
    }

    // Маска 2: инвертирование чётных строк в области данных.
    for (let row = 0; row < size; row += 1) {
      for (let c = 0; c < size; c += 1) {
        if (!isFunction[row][c] && row % 2 === 0) modules[row][c] = !modules[row][c];
      }
    }

    return modules;
  }

  function getBit(value, index) {
    return ((value >>> index) & 1) !== 0;
  }

  /* ------------------------------------------------------------------------
     Публичное API
     ------------------------------------------------------------------------ */

  /**
   * Текст → матрица QR.
   * @returns {{ok: true, size: number, modules: boolean[][]}} |
   *          {ok: false, error: string}
   */
  function encode(text) {
    const bytes = utf8Bytes(text);
    if (bytes.length > CAPACITY_L[MAX_VERSION - 1]) {
      return { ok: false, error: "Слишком длинная ссылка для QR" };
    }

    let version = 0;
    for (let v = 1; v <= MAX_VERSION; v += 1) {
      const headerBits = 4 + charCountBits(v);
      if (headerBits + bytes.length * 8 <= RS_BLOCKS_L[v - 1][0] * 8) {
        version = v;
        break;
      }
    }

    const bits = dataBits(bytes, version);
    padBits(bits, RS_BLOCKS_L[version - 1][0]);
    const finalBytes = interleave(bitsToBytes(bits), version);
    const modules = buildMatrix(version, finalBytes);
    const size = modules.length;

    return { ok: true, size: size, modules: modules };
  }

  MR.qr = {
    encode: encode,
    MAX_VERSION: MAX_VERSION,
  };
})(window);
