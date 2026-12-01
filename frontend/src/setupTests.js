require('@testing-library/jest-dom');

// jsdom does not provide TextEncoder/TextDecoder; react-router-dom requires
// them at import time (URL/encoding internals).
const { TextEncoder, TextDecoder } = require('util');

if (typeof globalThis.TextEncoder === 'undefined') {
  globalThis.TextEncoder = TextEncoder;
}
if (typeof globalThis.TextDecoder === 'undefined') {
  globalThis.TextDecoder = TextDecoder;
}
