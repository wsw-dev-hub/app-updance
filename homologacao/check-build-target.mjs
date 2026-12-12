const { WORKERS_CI, WORKERS_CI_BRANCH, UDX_HOMO_WORKER } = process.env;
if (WORKERS_CI && (WORKERS_CI_BRANCH !== "homologacao" ||
    UDX_HOMO_WORKER !== "app-homologacao")) {
  console.error("Build bloqueado: a branch homologacao só pode ser publicada pelo Worker de testes correspondente.");
  process.exit(1);
}
