'use strict';

module.exports = language => {
  const locale = require('../locales/' + language + '.json');
  return key => {
    const value = key.split('.').reduce((entry, part) => entry?.[part], locale);
    if (typeof value !== 'string') throw new Error('Missing translation: ' + key);
    return value;
  };
};
