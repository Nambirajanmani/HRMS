// Runs after "npm install" in Backend. On Render (which sets RENDER=true during builds) it also builds
// the Frontend, so the default build command "npm i" is enough to get both the API and the screens.
// Does nothing on other machines.
import { execSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const frontend = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../Frontend');

if (process.env.RENDER === 'true' && process.env.SKIP_FRONTEND_BUILD !== 'true' && existsSync(path.join(frontend, 'package.json'))) {
  console.log(`Building the Frontend in ${frontend} ...`);
  execSync('npm ci --include=dev && npm run build', { cwd: frontend, stdio: 'inherit' });
}
