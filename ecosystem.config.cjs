module.exports = {
  apps: [{
    name: 'boq-generator',
    script: 'server/index.ts',
    interpreter: 'node',
    interpreter_args: '--env-file-if-exists=.env',
    env: { NODE_ENV: 'production', PORT: 3791 },
  }],
};
