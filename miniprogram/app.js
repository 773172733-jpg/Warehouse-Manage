const userService = require('./services/user-service.js');
const env = require('./config/env.js');
const logger = require('./utils/logger.js');
const teamContext = require('./utils/team-context.js');

App({
  globalData: {
    user: null,
    currentMembership: null,
    currentTeam: null,
    currentRole: null,
    currentWarehouse: null,
    bootstrapStatus: 'idle',
    stockAlertsRefreshRequired: false,
    teamContextVersion: 0,
    pendingApplications: []
  },

  bootstrapPromise: null,
  bootstrapSequence: 0,

  onLaunch() {
    this.initCloud();
    this.bootstrap().catch(() => {
      // startup 页面会展示失败状态；这里收口 onLaunch 发起的同一个 Promise。
    });
  },

  initCloud() {
    logger.info('CloudBase init started.');

    if (!env.WAREHOUSE_CLOUD_ENV) {
      logger.warn('口袋仓库Go服务环境尚未配置，云端初始化不可用。');
      logger.info('CloudBase init finished.');
      return;
    }

    if (!wx.cloud) {
      logger.warn('CloudBase is not available in this runtime.');
      logger.info('CloudBase init finished.');
      return;
    }

    const cloudOptions = {
      env: env.WAREHOUSE_CLOUD_ENV,
      traceUser: true
    };

    try {
      wx.cloud.init(cloudOptions);
    } catch (error) {
      logger.error('CloudBase init failed.', error);
    } finally {
      logger.info('CloudBase init finished.');
    }
  },

  applyBootstrapResult(result) {
    this.bootstrapSequence += 1;
    this.globalData.user = result.user;
    this.globalData.pendingApplications = result.pendingApplications || [];
    if (result.membership && result.team) {
      teamContext.commitIdentity(this.globalData, result);
      this.globalData.bootstrapStatus = 'success';
    } else {
      this.clearTeamContext({ bootstrapStatus: 'success' });
    }
    return result;
  },

  clearTeamContext(options = {}) {
    this.bootstrapSequence += 1;
    teamContext.commitIdentity(this.globalData, {});
    teamContext.invalidateTeamScopedState(this.globalData);
    this.globalData.bootstrapStatus = options.bootstrapStatus || 'idle';
  },

  getCachedBootstrapResult() {
    return {
      user: this.globalData.user,
      membership: this.globalData.currentMembership,
      team: this.globalData.currentTeam,
      warehouse: this.globalData.currentWarehouse,
      pendingApplications: this.globalData.pendingApplications || [],
      onboardingRequired: !this.globalData.currentTeam
    };
  },

  bootstrap(options = {}) {
    const forceRefresh = Boolean(options.forceRefresh || options.force);
    if (!forceRefresh && this.globalData.bootstrapStatus === 'loading' && this.bootstrapPromise) {
      return this.bootstrapPromise;
    }

    if (!forceRefresh && this.globalData.bootstrapStatus === 'success') {
      return Promise.resolve(this.getCachedBootstrapResult());
    }

    logger.info('Bootstrap started.');
    this.globalData.bootstrapStatus = 'loading';
    const sequence = this.bootstrapSequence + 1;
    const contextVersion = teamContext.capture(this.globalData);
    this.bootstrapSequence = sequence;
    const currentPromise = userService.bootstrap()
      .then((result) => {
        if (sequence !== this.bootstrapSequence ||
            !teamContext.isCurrent(this.globalData, contextVersion)) {
          return this.getCachedBootstrapResult();
        }
        this.applyBootstrapResult(result);
        logger.info('Bootstrap succeeded.');
        return result;
      })
      .catch((error) => {
        if (sequence === this.bootstrapSequence) {
          this.globalData.bootstrapStatus = 'failed';
        }
        logger.error('Bootstrap failed.', error);
        throw error;
      })
      .finally(() => {
        if (this.bootstrapPromise === currentPromise) {
          this.bootstrapPromise = null;
        }
      });

    this.bootstrapPromise = currentPromise;
    return currentPromise;
  }
});
