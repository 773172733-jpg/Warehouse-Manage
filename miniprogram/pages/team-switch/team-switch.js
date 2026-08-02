const ROUTES = require('../../constants/routes.js');
const teamService = require('../../services/team-service.js');
const teamContext = require('../../utils/team-context.js');
const { createRequestKey } = require('../../utils/request-key.js');

const ROLE_LABELS = { owner: '创建者', admin: '管理员', viewer: '普通成员' };

function decorateTeam(item) {
  return Object.assign({}, item, {
    roleLabel: ROLE_LABELS[item.role] || '未知角色',
    statusLabel: item.membershipStatus === 'pending' ? '待审核' : '已加入'
  });
}

Page({
  data: {
    items: [],
    loading: true,
    loadingMore: false,
    error: '',
    nextCursor: null,
    switchingTeamId: ''
  },

  onLoad() {
    this.pageActive = true;
    this.requestVersion = 0;
    this.switchIntent = null;
    this.teamContextVersion = teamContext.capture(getApp().globalData);
  },

  onShow() {
    const changed = teamContext.syncPage(this, getApp().globalData, () => {
      this.requestVersion += 1;
      this.setData({ items: [], nextCursor: null, error: '', loading: true });
    });
    if (changed || !this.data.items.length) {
      this.loadFirstPage();
    }
  },

  onUnload() {
    this.pageActive = false;
    this.requestVersion += 1;
  },

  loadFirstPage() {
    const version = this.requestVersion + 1;
    const contextVersion = teamContext.capture(getApp().globalData);
    this.requestVersion = version;
    this.setData({ loading: true, loadingMore: false, error: '', items: [], nextCursor: null });
    return teamService.listOwnTeams({ limit: 20, statuses: ['active', 'pending'] })
      .then((response) => {
        if (!this.pageActive || version !== this.requestVersion ||
            !teamContext.isCurrent(getApp().globalData, contextVersion)) return;
        this.setData({
          items: (response.items || []).map(decorateTeam),
          nextCursor: response.nextCursor || null,
          loading: false
        });
      })
      .catch((error) => {
        if (!this.pageActive || version !== this.requestVersion ||
            !teamContext.isCurrent(getApp().globalData, contextVersion)) return;
        this.setData({
          loading: false,
          error: error && error.message ? error.message : '团队列表加载失败，请重试'
        });
      });
  },

  loadMore() {
    if (this.data.loading || this.data.loadingMore || !this.data.nextCursor) return;
    const version = this.requestVersion;
    const contextVersion = teamContext.capture(getApp().globalData);
    const cursor = this.data.nextCursor;
    this.setData({ loadingMore: true });
    teamService.listOwnTeams({ cursor, limit: 20, statuses: ['active', 'pending'] })
      .then((response) => {
        if (!this.pageActive || version !== this.requestVersion ||
            !teamContext.isCurrent(getApp().globalData, contextVersion)) return;
        this.setData({
          items: this.data.items.concat((response.items || []).map(decorateTeam)),
          nextCursor: response.nextCursor || null,
          loadingMore: false
        });
      })
      .catch((error) => {
        if (this.pageActive && version === this.requestVersion &&
            teamContext.isCurrent(getApp().globalData, contextVersion)) {
          this.setData({ loadingMore: false });
          wx.showToast({ title: error && error.message ? error.message : '加载失败', icon: 'none' });
        }
      });
  },

  handleTeamTap(event) {
    const teamId = String(event.currentTarget.dataset.teamId || '');
    const item = this.data.items.find((candidate) => candidate.teamId === teamId);
    if (!item || !item.canSwitch || item.isCurrent || this.data.switchingTeamId) return;
    if (!this.switchIntent || this.switchIntent.targetTeamId !== teamId) {
      this.switchIntent = { targetTeamId: teamId, requestKey: createRequestKey('team-switch') };
    }
    this.setData({ switchingTeamId: teamId });
    const originalVersion = teamContext.capture(getApp().globalData);
    teamService.switchTeam(this.switchIntent)
      .then((result) => {
        if (!this.pageActive) return null;
        const app = getApp();
        app.applyBootstrapResult(result);
        return app.bootstrap({ forceRefresh: true }).catch(() => result);
      })
      .then((result) => {
        if (!this.pageActive || !result) return;
        const switched = result.team && result.team.name ? result.team.name : item.teamName;
        this.switchIntent = null;
        wx.showToast({ title: '已切换至' + switched, icon: 'success' });
        wx.switchTab({ url: ROUTES.INVENTORY });
      })
      .catch((error) => {
        if (!this.pageActive) return;
        if (teamContext.isCurrent(getApp().globalData, originalVersion)) {
          wx.showToast({
            title: error && error.message ? error.message : '团队切换失败，请重试',
            icon: 'none'
          });
        }
      })
      .finally(() => {
        if (this.pageActive) this.setData({ switchingTeamId: '' });
      });
  },

  openCreate() {
    if (!this.data.switchingTeamId) {
      wx.navigateTo({ url: ROUTES.TEAM_SETUP + '?from=team-switch' });
    }
  },

  openJoin() {
    if (!this.data.switchingTeamId) {
      wx.navigateTo({ url: ROUTES.TEAM_JOIN + '?from=team-switch' });
    }
  }
});
