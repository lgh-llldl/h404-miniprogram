module.exports = {
  apps: [
    {
      name: "h404-test",
      cwd: __dirname,
      script: "server.js",
      instances: 1,
      exp_backoff_restart_delay: 250,
      min_uptime: 60000,
      max_restarts: 6,
      kill_timeout: 17000,
    },
  ],
};
