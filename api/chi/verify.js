'use strict';
const { getProvider } = require('../_lib/chi-provider.js');
const { makeVerifyHandler } = require('../_lib/chi-handlers.js');
module.exports = makeVerifyHandler({ getProvider, env: process.env });
