const S32 = '234567abcdefghijklmnopqrstuvwxyz';

let lastMs = 0;
let counter = 0;

function encodeTimeMicros(micros) {
  let n = micros;
  let out = '';
  for (let i = 0; i < 13; i += 1) {
    out = S32[Number(n % 32n)] + out;
    n /= 32n;
  }
  return out;
}

/**
 * Generate a TID (timestamp identifier) suitable for ATProto record keys.
 * Monotonic within process.
 * @returns {string}
 */
function tid() {
  const now = Date.now();
  if (now === lastMs) counter += 1;
  else {
    lastMs = now;
    counter = 0;
  }
  return encodeTimeMicros(BigInt(now) * 1000n + BigInt(counter));
}

module.exports = { tid };
