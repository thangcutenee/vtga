import { initDbSchema } from './schema.js';
import { runDailyAutoBackup } from './storage.js';

export {
  closeDb,
  getActiveDbPath,
  getConn,
  isSqliteBusyError,
  isSqliteConstraintError,
  prepareStmt,
  runTx,
  setActiveDbPath,
  withConn,
} from './connection.js';

export {
  hashPassword,
  hashPasswordAsync,
  isPlaintextStoredPassword,
  needsPasswordRehash,
  verifyPassword,
  verifyPasswordAsync,
} from './crypto.js';

export { invalidateSessionCache } from './session-cache.js';

export {
  listAuditLogs,
  parseLocalDateStr,
  writeAuditLog,
} from './audit.js';

export {
  canAccessAccount,
  canAccessSavedAsset,
  canAccessSavedPoster,
  cleanupServerStorage,
  createBackupZip,
  deleteAccount,
  findAccountsOwnershipByIds,
  findOwnerAccountsByQuery,
  getAccount,
  getServerStorageBreakdown,
  listAccounts,
  listAccountsByOwnerEmail,
  migrateSavedAssetsByOwner,
  persistAssetUrl,
  persistStateAssets,
  purgeExpiredPosters,
  renameAccount,
  restoreBackupZip,
  runDailyAutoBackup,
  sanitizeFilename,
  saveOrUpdateAccount,
} from './storage.js';

export {
  addAdminNotifications,
  authenticateOrRegisterGoogleUserAsync,
  authenticateUser,
  authenticateUserDetailed,
  authenticateUserDetailedAsync,
  changeUserPassword,
  changeUserPasswordAsync,
  countUsers,
  createPasswordResetCode,
  createSession,
  deleteAdminNotification,
  deleteSession,
  deleteUser,
  getAllowRegister,
  getAppSettingJson,
  getAuthMeSummary,
  getMaxUsers,
  getSessionUser,
  isSessionReauthFresh,
  listAdminNotifications,
  listUsers,
  notifyAdminPasswordResetFallback,
  registerUser,
  registerUserAsync,
  resetPasswordWithCode,
  resetPasswordWithCodeAsync,
  setAllowRegister,
  setAppSettingJson,
  setMaxUsers,
  updateUserRecoveryEmail,
  verifyAndRefreshSessionReauth,
  verifyAndRefreshSessionReauthAsync,
} from './users.js';

export {
  adminDeleteUser,
  adminResetUserPassword,
  adminResetUserPasswordAsync,
  adminRevokeUserSessions,
  adminSetUserRole,
  adminSetUserStatus,
  changeSelfPassword,
  changeSelfPasswordAsync,
  createOrUpgradeAdminCli,
  getAccountMe,
  getAdminDashboardStats,
  listAdminUsers,
  listUserSessions,
  logoutOtherSessions,
} from './admin.js';

export {
  adminAdjustUserWallet,
  adminCreateActivationCodes,
  adminDeleteActivationCode,
  adminListActivationCodes,
  adminSetUserQuota,
  canonicalizeEmail,
  checkGarenaPlanQuota,
  computeQuotaSnapshotFromRow,
  consumeGarenaPlanQuota,
  consumePosterQuota,
  DEFAULT_LIMIT_SETTINGS,
  getLimitSettings,
  getUserQuotaStatus,
  isDisposableEmailDomain,
  listWalletTransactions,
  redeemActivationCode,
  refundPosterQuota,
  sanitizeLimitSettings,
  saveLimitSettings,
} from './quota.js';

export {
  cancelQueuedRenderJob,
  claimRenderJobForProcessing,
  cleanupOldRenderJobs,
  countUserActiveRenderJobs,
  createRenderJob,
  DEFAULT_QUEUE_SETTINGS,
  generateOrderCode,
  getQueueSettings,
  getRenderJob,
  listAllActiveRenderJobs,
  listRecoverableRenderJobs,
  listUserRenderJobs,
  markRenderJobDone,
  markRenderJobFailed,
  QUEUE_SETTINGS_KEY,
  resetProcessingJobToQueued,
  sanitizeQueueSettings,
  saveQueueSettings,
} from './render-jobs.js';

export {
  DEFAULT_POSTER_DEFAULTS,
  DEFAULT_STORAGE_SETTINGS,
  getPosterDefaults,
  getPublicPosterRetentionPolicy,
  getStorageSettings,
  POSTER_DEFAULTS_KEY,
  recordStorageCleanupResult,
  sanitizePosterDefaults,
  sanitizeStorageSettings,
  savePosterDefaults,
  saveStorageSettings,
  STORAGE_SETTINGS_KEY,
} from './server-settings.js';

export function initDb({ runAutoBackup = true } = {}) {
  initDbSchema();
  if (runAutoBackup) {
    runDailyAutoBackup().catch(() => {});
  }
}
