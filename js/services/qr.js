/**
 * services/qr.js — генератор QR Code Model 2 без внешних зависимостей.
 *
 * Поддержка: byte mode, версии 1–40, уровень коррекции L, фиксированная
 * маска 2. Лимит данных — 2953 байта (v40-L, максимальная ёмкость byte
 * mode): всё, что не влезает, QR не строится и вызывающий код показывает
 * предупреждение.
 *
 * Состав: поле Галуа GF(256) (полином 0x11D), собственный Рид–Соломон
 * (многоблочный, с чередованием по байтам — версии 6+ делят данные на
 * несколько блоков, версии 14+ на две группы разной длины), BCH-строки
 * формата (0x537/0x5412) и версии (0x1F25), спиральное размещение.
 *
 * Таблицы характеристик версий (канонические значения ISO/IEC 18004,
 * уровень L) сверяются тестом с формулами спецификации и справочными
 * значениями (Thonky QR Code Tutorial, Nayuki QR-Code-generator).
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});

  /** Максимальная версия матрицы (40 → 177×177 модулей). */
  const MAX_VERSION = 40;

  /** Максимальный размер данных byte mode при уровне L, байт (v40-L). */
  const MAX_BYTES = 2953;

  /** Всего кодовых слов данных при уровне L, байт: индекс = версия − 1. */
  const CAPACITY_L = [
    19, 34, 55, 80, 108, 136, 156, 194, 232, 274,
    324, 370, 428, 461, 523, 589, 647, 721, 795, 861,
    932, 1006, 1094, 1174, 1276, 1370, 1468, 1531, 1631, 1735,
    1843, 1955, 2071, 2191, 2306, 2434, 2566, 2702, 2812, 2956,
  ];

  /**
   * Блоки Рида–Соломона, уровень L: [всего слов данных, слов ЕСС на блок,
   * коротких блоков, длина короткого, длинных блоков, длина длинного].
   * Индекс = версия − 1. Одна группа — все блоки равной длины; две группы
   * (с версии 14) отличаются на один байт данных в длинных блоках.
   */
  const RS_BLOCKS_L = [
    [19, 7, 1, 19, 0, 0],      // 1
    [34, 10, 1, 34, 0, 0],     // 2
    [55, 15, 1, 55, 0, 0],     // 3
    [80, 20, 1, 80, 0, 0],     // 4
    [108, 26, 1, 108, 0, 0],   // 5
    [136, 18, 2, 68, 0, 0],    // 6
    [156, 20, 2, 78, 0, 0],    // 7
    [194, 24, 2, 97, 0, 0],    // 8
    [232, 30, 2, 116, 0, 0],   // 9
    [274, 18, 2, 68, 2, 69],   // 10
    [324, 20, 4, 81, 0, 0],    // 11
    [370, 24, 2, 92, 2, 93],   // 12
    [428, 26, 4, 107, 0, 0],   // 13
    [461, 30, 3, 115, 1, 116], // 14
    [523, 22, 5, 87, 1, 88],   // 15
    [589, 24, 5, 98, 1, 99],   // 16
    [647, 28, 1, 107, 5, 108], // 17
    [721, 30, 5, 120, 1, 121], // 18
    [795, 28, 3, 113, 4, 114], // 19
    [861, 28, 3, 107, 5, 108], // 20
    [932, 28, 4, 116, 4, 117], // 21
    [1006, 28, 2, 111, 7, 112],// 22
    [1094, 30, 4, 121, 5, 122],// 23
    [1174, 30, 6, 117, 4, 118],// 24
    [1276, 26, 8, 106, 4, 107],// 25
    [1370, 28, 10, 114, 2, 115],// 26
    [1468, 30, 8, 122, 4, 123],// 27
    [1531, 30, 3, 117, 10, 118],// 28
    [1631, 30, 7, 116, 7, 117],// 29
    [1735, 30, 5, 115, 10, 116],// 30
    [1843, 30, 13, 115, 3, 116],// 31
    [1955, 30, 17, 115, 0, 0], // 32
    [2071, 30, 17, 115, 1, 116],// 33
    [2191, 30, 13, 115, 6, 116],// 34
    [2306, 30, 12, 121, 7, 122],// 35
    [2434, 30, 6, 121, 14, 122],// 36
    [2566, 30, 17, 122, 4, 123],// 37
    [2702, 30, 4, 122, 18, 123],// 38
    [2812, 30, 20, 117, 4, 118],// 39
    [2956, 30, 19, 118, 6, 119],// 40
  ];

  /** Координаты alignment-паттернов (строка и столбец одновременно). */
  const ALIGNMENT = [
    [],                        // 1
    [6, 18],                   // 2
    [6, 22],                   // 3
    [6, 26],                   // 4
    [6, 30],                   // 5
    [6, 34],                   // 6
    [6, 22, 38],               // 7
    [6, 24, 42],               // 8
    [6, 26, 46],               // 9
    [6, 28, 50],               // 10
    [6, 30, 54],               // 11
    [6, 32, 58],               // 12
    [6, 34, 62],               // 13
    [6, 26, 46, 66],           // 14
    [6, 26, 48, 70],           // 15
    [6, 26, 50, 74],           // 16
    [6, 30, 54, 78],           // 17
    [6, 30, 56, 82],           // 18
    [6, 30, 58, 86],           // 19
    [6, 34, 62, 90],           // 20
    [6, 28, 50, 72, 94],       // 21
    [6, 26, 50, 74, 98],       // 22
    [6, 30, 54, 78, 102],      // 23
    [6, 28, 54, 80, 106],      // 24
    [6, 32, 58, 84, 110],      // 25
    [6, 30, 58, 86, 114],      // 26
    [6, 34, 62, 90, 118],      // 27
    [6, 26, 50, 74, 98, 122],  // 28
    [6, 30, 54, 78, 102, 126], // 29
    [6, 26, 52, 78, 104, 130], // 30
    [6, 30, 56, 82, 108, 134], // 31
    [6, 34, 60, 86, 112, 138], // 32
    [6, 30, 58, 86, 114, 142], // 33
    [6, 34, 62, 90, 118, 146], // 34
    [6, 30, 54, 78, 102, 126, 150], // 35
    [6, 24, 50, 76, 102, 128, 154], // 36
    [6, 28, 54, 80, 106, 132, 158], // 37
    [6, 32, 58, 84, 110, 136, 162], // 38
    [6, 26, 54, 82, 110, 138, 166], // 39
    [6, 30, 58, 86, 114, 142, 170], // 40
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

  /**
   * Данные блоков + ЕСС, чередование по байту. Версии 6+ делят данные на
   * несколько блоков (short/long, с версии 14 две группы), финальная
   * последовательность — байты всех блоков данных по очереди (лишний байт
   * длинных блоков на своём месте в чередовании), затем ЕСС всех блоков.
   */
  function interleave(bytes, version) {
    const spec = RS_BLOCKS_L[version - 1];
    const eccPerBlock = spec[1];
    const shortBlocks = spec[2];
    const shortLen = spec[3];
    const longBlocks = spec[4];
    const longLen = spec[5];
    const blockCount = shortBlocks + longBlocks;
    const maxLen = Math.max(shortLen, longLen);

    const generator = rsGenerator(eccPerBlock);
    const dataBlocks = [];
    const eccBlocks = [];
    let offset = 0;
    for (let i = 0; i < blockCount; i += 1) {
      const length = i < shortBlocks ? shortLen : longLen;
      const block = bytes.slice(offset, offset + length);
      offset += length;
      dataBlocks.push(block);
      eccBlocks.push(rsRemainder(block, generator));
    }

    const finalBytes = [];
    for (let i = 0; i < maxLen; i += 1) {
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

    // Alignment-паттерны: все комбинации координат, кроме трёх углов,
    // где центр попал бы на поисковый паттерн. Паттерны на линиях
    // тайминга (координата 6) ставятся — по спецификации они перекрывают
    // тайминг (тайминг «проходит сквозь» них).
    const coords = ALIGNMENT[version - 1];
    const last = coords.length - 1;
    for (let i = 0; i <= last; i += 1) {
      for (let j = 0; j <= last; j += 1) {
        const corner =
          (i === 0 && j === 0) ||
          (i === 0 && j === last) ||
          (i === last && j === 0);
        if (corner) continue;
        for (let dy = -2; dy <= 2; dy += 1) {
          for (let dx = -2; dx <= 2; dx += 1) {
            const dist = Math.max(Math.abs(dy), Math.abs(dx));
            setFunction(coords[i] + dy, coords[j] + dx, dist !== 1);
          }
        }
      }
    }

    // Строка формата: две копии по 15 бит вокруг поисковых паттернов.
    // Первая копия: биты 0–6 — столбец 8, биты 8–14 — строка 8.
    const bits = formatBitsL();
    for (let i = 0; i <= 5; i += 1) setFunction(i, 8, getBit(bits, i));
    setFunction(7, 8, getBit(bits, 6));
    setFunction(8, 8, getBit(bits, 7));
    setFunction(8, 7, getBit(bits, 8));
    for (let i = 9; i < 15; i += 1) setFunction(8, 14 - i, getBit(bits, i));
    // Вторая копия: биты 0–7 — строка 8 справа, биты 8–14 — столбец 8 снизу.
    for (let i = 0; i < 8; i += 1) setFunction(8, size - 1 - i, getBit(bits, i));
    for (let i = 8; i < 15; i += 1) setFunction(size - 15 + i, 8, getBit(bits, i));
    // Постоянный тёмный модуль — под столбцом формата.
    setFunction(size - 8, 8, true);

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

    // Маска 2: инвертирование столбцов, кратных 3 (i mod 3 = 0), — та же,
    // что заявлена в строке формата (маска 1 была бы «чётные строки»).
    for (let row = 0; row < size; row += 1) {
      for (let c = 0; c < size; c += 1) {
        if (!isFunction[row][c] && c % 3 === 0) modules[row][c] = !modules[row][c];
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
   * Текст → матрица QR (минимальная подходящая версия 1–40).
   * @returns {{ok: true, size: number, modules: boolean[][]}} |
   *          {ok: false, error: string}
   */
  function encode(text) {
    const bytes = utf8Bytes(text);
    if (bytes.length > MAX_BYTES) {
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
    MAX_BYTES: MAX_BYTES,
    CAPACITY_L: CAPACITY_L,
    RS_BLOCKS_L: RS_BLOCKS_L,
    ALIGNMENT: ALIGNMENT,
  };
})(window);
