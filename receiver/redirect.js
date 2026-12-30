class Redirect {
  async init() {
    // NOOP;
  }

  async disconnect() {
    // NOOP;
  }

  async play() {
    // NOOP - happens on the frontend
    return { result: true, output: '' };
  }
}
module.exports = Redirect;
