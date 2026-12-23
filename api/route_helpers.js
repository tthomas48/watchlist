function asyncHandler(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

function sendError(res, err, defaultStatus = 500) {
  const status = err.status || defaultStatus;
  res.status(status).json({ message: err.message || 'Error' });
}

function parseBoolQuery(value, fallback = false) {
  if (value === undefined || value === null || value === '') {
    return fallback;
  }
  const s = String(value).trim().toLowerCase();
  return s === '1' || s === 'true' || s === 'yes' || s === 'on';
}

/** @param {unknown} value @param {{ min?: number, max?: number }} [bounds] */
function parseOptionalIntQuery(value, bounds = {}) {
  const min = bounds.min ?? 1;
  const max = bounds.max ?? 100;
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  const n = parseInt(String(value), 10);
  if (Number.isNaN(n)) {
    return undefined;
  }
  return Math.min(max, Math.max(min, n));
}

module.exports = {
  asyncHandler,
  sendError,
  parseBoolQuery,
  parseOptionalIntQuery,
};
