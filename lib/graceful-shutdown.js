// Docker beendet Container mit SIGTERM. Ohne Handler ignoriert Node als PID 1
// das Signal, und die Datenbank würde nach zehn Sekunden hart abgebrochen.
function createShutdown({ server, close, exit = process.exit, logger = console, timeoutMs = 5000 }) {
  let started = false;
  return (signal) => {
    if (started) return;
    started = true;
    logger.log(`CryptoBuch wird beendet (${signal}).`);
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      let code = 0;
      try { close(); } catch (error) { code = 1; logger.error(`Datenbank konnte nicht sauber geschlossen werden: ${error.message}`); }
      exit(code);
    };
    // Laufende Anfragen dürfen kurz fertig werden, offene Leerlaufverbindungen nicht blockieren.
    setTimeout(() => { server.closeAllConnections?.(); finish(); }, timeoutMs).unref();
    server.close(finish);
    server.closeIdleConnections?.();
  };
}

function registerShutdown(options) {
  const shutdown = createShutdown(options);
  for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => shutdown(signal));
  return shutdown;
}

module.exports = { createShutdown, registerShutdown };
