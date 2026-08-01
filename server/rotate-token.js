/* Rotate the pairing token. Every paired phone and the extension must be
 * re-paired afterwards — that is the point of it. */
import * as store from './store.js';

const token = store.rotateToken();
console.log('');
console.log('  New token:', token);
console.log('  Re-pair every phone and the browser extension.');
console.log('');
