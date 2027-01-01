module.exports = {
  apps: [
    {
      name: 'dompet-saya',
      cwd: __dirname,
      interpreter: process.execPath,
      script: 'dist/server/index.js',
      instances: 1,
      exec_mode: 'fork',
      max_memory_restart: '512M',
      env: { NODE_ENV: 'production', PORT: '3100', DATABASE_PATH: './data/app.db' },
    },
    {
      name: 'fintrack-lp-alerts',
      cwd: __dirname,
      interpreter: process.execPath,
      script: 'dist/server/lpAlertWorker.js',
      instances: 1,
      exec_mode: 'fork',
      restart_delay: 3000,
      env: { NODE_ENV: 'production', DATABASE_PATH: './data/app.db' },
    },
  ],
};
