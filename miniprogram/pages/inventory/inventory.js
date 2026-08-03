const ROUTES = require('../../constants/routes.js');
const productService = require('../../services/product-service.js');
const teamService = require('../../services/team-service.js');
const productView = require('../../utils/product-view.js');
const teamContext = require('../../utils/team-context.js');
const avatarCatalog = require('../../constants/member-avatars.js');
const memberGroup = require('./inventory-members.js');

const EMPTY_SUMMARY = { total: 0, lowCount: 0, outCount: 0 };
const FAB_ANIMATION_MS = 540;
const STOCK_FILTERS = [
  { value: '', label: '全部' },
  { value: 'normal', label: '正常' },
  { value: 'low', label: '低库存' },
  { value: 'out', label: '缺货' }
];

function hasActiveTeam(globalData) {
  const source = globalData || {};
  return Boolean(
    source.currentMembership && source.currentMembership.status === 'active' &&
    source.currentTeam && source.currentTeam.id &&
    source.currentWarehouse && source.currentWarehouse.id
  );
}

function hasTeamContext(globalData) {
  const source = globalData || {};
  const membership = source.currentMembership;
  return Boolean(
    membership && membership.status !== 'pending' && membership.status !== 'removed' &&
    source.currentTeam && source.currentTeam.id &&
    source.currentWarehouse && source.currentWarehouse.id
  );
}

Page({
  data: {
    items: [],
    loading: true,
    refreshing: false,
    loadingMore: false,
    error: '',
    hasMore: false,
    nextCursor: null,
    keyword: '',
    selectedCategory: '全部',
    selectedStockStatus: '',
    initialized: false,
    categories: productView.PRODUCT_CATEGORIES,
    stockFilters: STOCK_FILTERS,
    summary: EMPTY_SUMMARY,
    warehouseName: '当前仓库',
    placeholder: '搜索产品名称、型号或编码',
    searchFocused: false,
    scanning: false,
    fabSpinning: false,
    canCreateProduct: false,
    hasTeam: false,
    noTeam: false,
    memberStatus: 'idle',
    memberAvatars: [],
    memberTotal: 0,
    memberOverflow: 0,
    navSpacerStyle: ''
  },

  onLoad() {
    this.pageActive = true;
    this.searchTimer = null;
    this.fabTimer = null;
    this.queryVersion = 0;
    this.memberRequestVersion = 0;
    this.preparingPromise = null;
    this.awaitingCreateReturn = false;
    this.teamNavigationPending = false;
    this.teamContextVersion = teamContext.capture(getApp().globalData);
    this.calcSafeTop();
  },

  onShow() {
    const app = getApp();
    this.teamNavigationPending = false;
    const contextChanged = teamContext.syncPage(this, app.globalData, () => {
      this.resetForTeamChange();
    });
    this.applyCurrentContext();
    this.refreshTeamMembers();
    const needsRefresh = Boolean(app.globalData && app.globalData.inventoryRefreshRequired);
    if (needsRefresh && app.globalData) {
      app.globalData.inventoryRefreshRequired = false;
    }
    if (!this.data.initialized || this.awaitingCreateReturn || needsRefresh || contextChanged) {
      this.awaitingCreateReturn = false;
      this.prepareAndReload();
    }
  },

  onUnload() {
    this.pageActive = false;
    this.queryVersion += 1;
    this.memberRequestVersion += 1;
    if (this.searchTimer) {
      clearTimeout(this.searchTimer);
      this.searchTimer = null;
    }
    if (this.fabTimer) {
      clearTimeout(this.fabTimer);
      this.fabTimer = null;
    }
  },

  onPullDownRefresh() {
    this.refreshTeamMembers({ clear: true });
    return this.prepareAndReload({ refreshing: true, forceBootstrap: true })
      .finally(() => wx.stopPullDownRefresh());
  },

  onReachBottom() {
    this.loadMore();
  },

  safeSetData(updates, callback) {
    if (this.pageActive) {
      this.setData(updates, callback);
    }
  },

  calcSafeTop() {
    const system = wx.getWindowInfo
      ? wx.getWindowInfo()
      : (wx.getSystemInfoSync ? wx.getSystemInfoSync() : {});
    const menu = wx.getMenuButtonBoundingClientRect ? wx.getMenuButtonBoundingClientRect() : null;
    const statusBar = system.statusBarHeight || 20;
    const hasMenu = menu && menu.height > 0 && menu.top >= statusBar;
    const navigationHeight = hasMenu
      ? Math.max(44, (menu.top - statusBar) * 2 + menu.height)
      : 44;
    this.safeSetData({
      navSpacerStyle: 'height:' + (statusBar + navigationHeight) + 'px'
    });
  },

  resetForTeamChange() {
    this.queryVersion += 1;
    this.memberRequestVersion += 1;
    if (this.searchTimer) {
      clearTimeout(this.searchTimer);
      this.searchTimer = null;
    }
    this.setData({
      items: [],
      keyword: '',
      loading: true,
      refreshing: false,
      loadingMore: false,
      error: '',
      initialized: false,
      hasMore: false,
      nextCursor: null,
      summary: EMPTY_SUMMARY,
      memberStatus: 'idle',
      memberAvatars: [],
      memberTotal: 0,
      memberOverflow: 0
    });
  },

  applyCurrentContext() {
    const globalData = getApp().globalData || {};
    const activeTeam = hasTeamContext(globalData);
    const role = activeTeam ? globalData.currentRole : '';
    const warehouse = activeTeam ? globalData.currentWarehouse : null;
    this.safeSetData({
      hasTeam: activeTeam,
      noTeam: !activeTeam,
      canCreateProduct: role === 'owner' || role === 'admin',
      warehouseName: warehouse && warehouse.name ? warehouse.name : '当前仓库'
    });
  },

  applyCurrentRole() {
    this.applyCurrentContext();
  },

  clearMemberGroup(status) {
    this.memberRequestVersion += 1;
    this.safeSetData({
      memberStatus: status || 'idle',
      memberAvatars: [],
      memberTotal: 0,
      memberOverflow: 0
    });
  },

  refreshTeamMembers(options = {}) {
    const app = getApp();
    if (!this.pageActive || !hasActiveTeam(app.globalData)) {
      this.clearMemberGroup('idle');
      return Promise.resolve();
    }
    const contextVersion = teamContext.capture(app.globalData);
    const requestVersion = this.memberRequestVersion + 1;
    this.memberRequestVersion = requestVersion;
    this.safeSetData(Object.assign({ memberStatus: 'loading' }, options.clear ? {
      memberAvatars: [], memberTotal: 0, memberOverflow: 0
    } : {}));
    return teamService.listMembers({ status: 'active' })
      .then((response) => {
        if (!this.pageActive || requestVersion !== this.memberRequestVersion ||
            !teamContext.isCurrent(getApp().globalData, contextVersion)) return;
        const model = memberGroup.buildMemberGroup(response);
        this.safeSetData({
          memberStatus: 'ready',
          memberAvatars: model.visibleMembers,
          memberTotal: model.total,
          memberOverflow: model.overflow
        });
      })
      .catch(() => {
        if (!this.pageActive || requestVersion !== this.memberRequestVersion ||
            !teamContext.isCurrent(getApp().globalData, contextVersion)) return;
        this.clearMemberGroup('error');
      });
  },

  onMemberAvatarError(event) {
    const memberId = String(event.currentTarget.dataset.memberId || '');
    const index = this.data.memberAvatars.findIndex((item) => item.id === memberId);
    if (index < 0) return;
    const currentPath = this.data.memberAvatars[index].avatarPath;
    const fallbackPath = avatarCatalog.getAvatarPath('', memberId);
    const path = 'memberAvatars[' + index + '].avatarPath';
    this.safeSetData({ [path]: currentPath === fallbackPath ? '' : fallbackPath });
  },

  openTeamTab() {
    if (!this.data.hasTeam || this.teamNavigationPending) return;
    this.teamNavigationPending = true;
    wx.switchTab({
      url: ROUTES.TEAM,
      fail: () => {
        this.teamNavigationPending = false;
        if (this.pageActive) {
          wx.showToast({ title: '团队页面打开失败，请重试', icon: 'none' });
        }
      }
    });
  },

  prepareAndReload(options = {}) {
    if (this.preparingPromise) {
      return this.preparingPromise;
    }
    const app = getApp();
    const needsBootstrap = options.forceBootstrap ||
      !app.globalData || app.globalData.bootstrapStatus !== 'success';
    const bootstrap = needsBootstrap && app.bootstrap
      ? app.bootstrap({ forceRefresh: Boolean(options.forceBootstrap) })
      : Promise.resolve({
        membership: app.globalData && app.globalData.currentMembership,
        team: app.globalData && app.globalData.currentTeam,
        warehouse: app.globalData && app.globalData.currentWarehouse,
        onboardingRequired: !hasTeamContext(app.globalData)
      });

    const currentPromise = bootstrap
      .then((result) => {
        if (!this.pageActive) return null;
        const contextChanged = teamContext.syncPage(this, app.globalData, () => {
          this.resetForTeamChange();
        });
        this.applyCurrentContext();
        if (contextChanged) {
          this.refreshTeamMembers({ clear: true });
        }
        if (!result || result.onboardingRequired || !result.membership || !result.team || !result.warehouse) {
          this.clearInventoryForNoTeam();
          return null;
        }
        return this.reloadInventory({ refreshing: Boolean(options.refreshing) });
      })
      .catch((error) => {
        if (!this.pageActive) return;
        if (productView.isContextInvalid(error)) {
          return this.recoverContext();
        }
        this.safeSetData({
          loading: false,
          refreshing: false,
          initialized: true,
          error: productView.getLoadErrorMessage(error)
        });
      })
      .finally(() => {
        if (this.preparingPromise === currentPromise) {
          this.preparingPromise = null;
        }
      });
    this.preparingPromise = currentPromise;
    return currentPromise;
  },

  clearInventoryForNoTeam() {
    this.queryVersion += 1;
    this.clearMemberGroup('idle');
    this.safeSetData({
      items: [],
      loading: false,
      refreshing: false,
      loadingMore: false,
      initialized: true,
      error: '',
      hasMore: false,
      nextCursor: null,
      summary: EMPTY_SUMMARY,
      hasTeam: false,
      noTeam: true,
      canCreateProduct: false
    });
  },

  reloadInventory(options = {}) {
    if (this.searchTimer) {
      clearTimeout(this.searchTimer);
      this.searchTimer = null;
    }
    const contextVersion = teamContext.capture(getApp().globalData);
    const version = this.queryVersion + 1;
    this.queryVersion = version;
    const refreshing = Boolean(options.refreshing);
    this.safeSetData({
      items: [],
      loading: !refreshing,
      refreshing,
      loadingMore: false,
      error: '',
      hasMore: false,
      nextCursor: null,
      summary: EMPTY_SUMMARY
    });

    const params = productView.buildListParams(this.data);
    return productService.listProducts(params)
      .then((response) => {
        if (!this.pageActive || version !== this.queryVersion ||
            !teamContext.isCurrent(getApp().globalData, contextVersion)) return;
        const normalized = productView.normalizeListResponse(response);
        const items = productView.mergeInventoryItems([], normalized.items);
        this.safeSetData({
          items,
          loading: false,
          refreshing: false,
          error: '',
          hasMore: normalized.hasMore && Boolean(normalized.nextCursor),
          nextCursor: normalized.nextCursor,
          initialized: true,
          noTeam: false,
          summary: normalized.summary || productView.getLoadedSummary(items)
        });
      })
      .catch((error) => {
        if (!this.pageActive || version !== this.queryVersion ||
            !teamContext.isCurrent(getApp().globalData, contextVersion)) return;
        if (productView.isContextInvalid(error)) {
          return this.recoverContext();
        }
        this.safeSetData({
          items: [],
          loading: false,
          refreshing: false,
          error: productView.getLoadErrorMessage(error),
          hasMore: false,
          nextCursor: null,
          initialized: true,
          summary: EMPTY_SUMMARY
        });
      });
  },

  loadMore() {
    if (!this.pageActive || this.data.loading || this.data.refreshing ||
        this.data.loadingMore || !this.data.hasMore || !this.data.nextCursor) {
      return Promise.resolve();
    }
    const contextVersion = teamContext.capture(getApp().globalData);
    const version = this.queryVersion;
    const cursor = this.data.nextCursor;
    this.safeSetData({ loadingMore: true, error: '' });
    const params = productView.buildListParams(this.data, cursor);
    return productService.listProducts(params)
      .then((response) => {
        if (!this.pageActive || version !== this.queryVersion ||
            !teamContext.isCurrent(getApp().globalData, contextVersion)) return;
        const normalized = productView.normalizeListResponse(response);
        const items = productView.mergeInventoryItems(this.data.items, normalized.items);
        this.safeSetData({
          items,
          loadingMore: false,
          error: '',
          hasMore: normalized.hasMore && Boolean(normalized.nextCursor),
          nextCursor: normalized.nextCursor
        });
      })
      .catch((error) => {
        if (!this.pageActive || version !== this.queryVersion ||
            !teamContext.isCurrent(getApp().globalData, contextVersion)) return;
        if (error && error.code === 'INVALID_CURSOR') {
          wx.showToast({ title: '列表状态已失效，正在重新加载', icon: 'none' });
          return this.reloadInventory();
        }
        if (productView.isContextInvalid(error)) {
          return this.recoverContext();
        }
        this.safeSetData({ loadingMore: false, error: productView.getLoadErrorMessage(error) });
      });
  },

  handleRetry() {
    if (this.data.items.length && this.data.hasMore && this.data.nextCursor) {
      return this.loadMore();
    }
    return this.prepareAndReload();
  },

  onSearchInput(event) {
    const keyword = String(event.detail.value || '').slice(0, 40);
    this.safeSetData({ keyword });
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => {
      this.searchTimer = null;
      if (this.pageActive) this.reloadInventory();
    }, productView.SEARCH_DEBOUNCE_MS);
  },

  onSearchClear() {
    if (this.searchTimer) {
      clearTimeout(this.searchTimer);
      this.searchTimer = null;
    }
    this.safeSetData({ keyword: '' }, () => this.reloadInventory());
  },

  onSearchFocus() {
    this.safeSetData({ searchFocused: true });
  },

  onSearchBlur() {
    this.safeSetData({ searchFocused: false });
  },

  onScanTap() {
    if (this.data.scanning || !this.data.hasTeam) return;
    this.safeSetData({ scanning: true });
    wx.scanCode({
      scanType: ['barCode', 'qrCode'],
      success: (result) => {
        const keyword = String(result && result.result || '').trim().slice(0, 40);
        if (!keyword || !this.pageActive) return;
        this.safeSetData({ keyword }, () => this.reloadInventory());
      },
      fail: (error) => {
        if (this.pageActive && error && !/cancel/i.test(error.errMsg || '')) {
          wx.showToast({ title: '扫码失败，请重试', icon: 'none' });
        }
      },
      complete: () => this.safeSetData({ scanning: false })
    });
  },

  onCategoryTap(event) {
    const category = String(event.currentTarget.dataset.category || '').trim();
    if (!productView.PRODUCT_CATEGORIES.includes(category) || category === this.data.selectedCategory) return;
    this.safeSetData({ selectedCategory: category }, () => this.reloadInventory());
  },

  onStockStatusTap(event) {
    const stockStatus = String(event.currentTarget.dataset.status || '').trim();
    const allowed = STOCK_FILTERS.some((item) => item.value === stockStatus);
    if (!allowed || stockStatus === this.data.selectedStockStatus) return;
    this.safeSetData({ selectedStockStatus: stockStatus }, () => this.reloadInventory());
  },

  onSummaryTap(event) {
    const stockStatus = String(event.currentTarget.dataset.status || '').trim();
    if (!['', 'low', 'out'].includes(stockStatus)) return;
    if (stockStatus === this.data.selectedStockStatus) {
      this.reloadInventory();
      return;
    }
    this.safeSetData({ selectedStockStatus: stockStatus }, () => this.reloadInventory());
  },

  onAlertSummaryTap(event) {
    const requested = String(event.currentTarget.dataset.alertType || '').trim();
    const alertType = requested === 'out' || this.data.selectedStockStatus === 'out' ? 'out' : 'low';
    wx.navigateTo({
      url: ROUTES.STOCK_ALERTS + '?alertType=' + encodeURIComponent(alertType)
    });
  },

  openTeamSetup(event) {
    const mode = String(event.currentTarget.dataset.mode || 'create');
    const url = mode === 'join' ? ROUTES.TEAM_JOIN : ROUTES.TEAM_SETUP + '?intent=create';
    wx.navigateTo({ url });
  },

  onAddTap() {
    const role = getApp().globalData && getApp().globalData.currentRole;
    if (role !== 'owner' && role !== 'admin') {
      wx.showToast({ title: '你没有创建产品的权限', icon: 'none', duration: 2000 });
      return;
    }
    if (this.fabTimer || this.data.fabSpinning) return;
    this.safeSetData({ fabSpinning: true });
    this.fabTimer = setTimeout(() => {
      this.fabTimer = null;
      if (!this.pageActive) return;
      this.safeSetData({ fabSpinning: false });
      this.openCreateProduct();
    }, FAB_ANIMATION_MS);
  },

  openCreateProduct() {
    this.awaitingCreateReturn = true;
    wx.navigateTo({
      url: '/pages/product-edit/product-edit?mode=create',
      fail: () => {
        this.awaitingCreateReturn = false;
      }
    });
  },

  onCardTap(event) {
    this.openProduct(event.currentTarget.dataset.warehouseProductId);
  },

  onCoverImageError(event) {
    const warehouseProductId = event.currentTarget.dataset.warehouseProductId;
    if (!warehouseProductId) return;
    const match = this.data.items.find((item) => item.warehouseProductId === warehouseProductId);
    if (!match || !match.cover || match.cover.type !== 'image') return;
    const path = 'items[' + this.data.items.indexOf(match) + '].cover';
    this.safeSetData({ [path]: productView.markCoverImageFailed(match.cover, match.name) });
  },

  onCardMenu(event) {
    const warehouseProductId = event.currentTarget.dataset.warehouseProductId;
    if (!warehouseProductId) return;
    if (!this.data.canCreateProduct) {
      this.openProduct(warehouseProductId);
      return;
    }
    wx.showActionSheet({
      itemList: ['查看详情', '入库', '出库'],
      success: (result) => {
        if (result.tapIndex === 0) {
          this.openProduct(warehouseProductId);
        } else {
          this.openStockOperation(warehouseProductId, result.tapIndex === 1 ? 'inbound' : 'outbound');
        }
      }
    });
  },

  openStockOperation(warehouseProductId, mode) {
    const id = String(warehouseProductId || '').trim();
    if (!id) {
      wx.showToast({ title: '产品标识无效，请刷新后重试', icon: 'none' });
      return;
    }
    wx.navigateTo({
      url: '/pages/stock-operation/stock-operation?mode=' + encodeURIComponent(mode) +
        '&warehouseProductId=' + encodeURIComponent(id)
    });
  },

  openProduct(warehouseProductId) {
    const id = String(warehouseProductId || '').trim();
    if (!id) {
      wx.showToast({ title: '产品标识无效，请刷新后重试', icon: 'none' });
      return;
    }
    wx.navigateTo({
      url: ROUTES.PRODUCT_DETAIL + '?warehouseProductId=' + encodeURIComponent(id)
    });
  },

  recoverContext() {
    const app = getApp();
    this.resetForTeamChange();
    if (app.clearTeamContext) app.clearTeamContext();
    const refresh = app.bootstrap ? app.bootstrap({ forceRefresh: true }) : Promise.resolve(null);
    return refresh.catch(() => null).then((result) => {
      if (!this.pageActive) return;
      this.teamContextVersion = teamContext.capture(app.globalData);
      this.applyCurrentContext();
      this.refreshTeamMembers({ clear: true });
      if (!result || result.onboardingRequired || !hasTeamContext(app.globalData)) {
        this.clearInventoryForNoTeam();
        this.openStartup();
        return;
      }
      return this.reloadInventory();
    });
  },

  openStartup() {
    wx.reLaunch({ url: ROUTES.STARTUP });
  }
});
