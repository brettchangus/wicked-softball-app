import fs from 'node:fs';
import vm from 'node:vm';

// Loads the classic browser script assets/gamechanger-links.js the way a page does and returns its globals.
const context = vm.createContext({});
vm.runInContext(fs.readFileSync(new URL('../../assets/gamechanger-links.js', import.meta.url), 'utf8'), context);
export const { gameChangerAppUrl } = context;
