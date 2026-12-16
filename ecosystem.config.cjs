module.exports = {
  apps: [{
    name: 'boq-generator',
    script: 'server/index.ts',
    interpreter: 'node',
    interpreter_args: '--env-file-if-exists=.env',
    // PORT and the rest come from .env; a value set here would override it.
    env: { NODE_ENV: 'production' },
  }],
};
