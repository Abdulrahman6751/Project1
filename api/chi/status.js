'use strict';
const { getProvider } = require('../_lib/chi-provider.js');
const { makeStatusHandler } = require('../_lib/chi-handlers.js');
module.exports = makeStatusHandler({ getProvider, env: process.env });
