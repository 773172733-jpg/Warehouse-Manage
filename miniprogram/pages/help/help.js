var appMeta = require('../../config/app-meta.js');

var HELP_SECTIONS = [
  {
    key: 'quick-start',
    title: '快速开始',
    items: [
      '创建团队仓库，填写团队名称和默认仓库名称。',
      '通过邀请码申请加入其他团队仓库。',
      '从团队切换入口在多个团队仓库之间切换。',
      '待审核期间不能进入目标仓库，需要等待团队创建者审核。'
    ]
  },
  {
    key: 'products',
    title: '商品管理',
    items: [
      '创建商品并设置名称、编码、型号、分类和单位。',
      '可以使用文字、系统贴图或主动选择的图片作为商品封面。',
      '创建者和管理员可以编辑商品。',
      '从仓库移除的商品进入产品回收站，可在符合条件时恢复。',
      '团队创建者可以管理共享目录回收站。'
    ]
  },
  {
    key: 'stock',
    title: '库存操作',
    items: [
      '入库增加当前商品库存，出库会检查可用数量。',
      '盘点用于把库存调整为实际数量。',
      '商品详情可以查看单商品库存记录。',
      '出入库页可以查看全仓流水。',
      '库存预警页集中显示低库存和缺货商品。'
    ]
  }
];

var ROLE_GUIDES = [
  {
    role: 'Owner',
    label: '创建者',
    summary: '管理商品、库存、成员审核、团队名称和成员备注；可以解散团队，但不能直接退出自己拥有的团队。'
  },
  {
    role: 'Admin',
    label: '管理员',
    summary: '管理商品和库存，查看和管理成员备注；可以退出团队，但不能解散团队。'
  },
  {
    role: 'Viewer',
    label: '普通成员',
    summary: '查看商品、库存、流水和成员；不能新增、编辑、入库、出库或盘点，可以退出团队且不能查看管理备注。'
  }
];

var FAQS = [
  {
    question: '为什么我不能编辑商品？',
    answer: 'Viewer是只读角色，不能新增或编辑商品，也不能执行库存写入操作。'
  },
  {
    question: '为什么申请加入后还不能进入？',
    answer: 'Pending表示申请仍在等待团队创建者审核，审核通过前不能读取目标团队的仓库数据。'
  },
  {
    question: '如何切换仓库？',
    answer: '在团队页或我的页打开团队切换入口，选择一个已加入且状态正常的团队仓库。'
  },
  {
    question: '退出团队和解散团队有什么区别？',
    answer: '退出只移除当前成员与该团队的关系；解散只能由Owner执行，并停止整个团队继续访问。'
  },
  {
    question: '删除商品后库存流水会消失吗？',
    answer: '不会直接删除。库存流水用于保留历史操作记录，商品移除或逻辑删除不会改写已有流水。'
  },
  {
    question: '为什么切换仓库后看不到之前的商品？',
    answer: '不同团队仓库的数据相互隔离，切换后只显示当前团队仓库内的商品、库存和流水。'
  }
];

Page({
  data: {
    appName: appMeta.APP_NAME,
    displayVersion: appMeta.DISPLAY_VERSION,
    releaseLabel: appMeta.RELEASE_CHANNEL === 'stable' ? '正式版' : '测试版本',
    sections: HELP_SECTIONS,
    roles: ROLE_GUIDES,
    faqs: FAQS,
    expandedFaqIndex: -1
  },

  toggleFaq: function (event) {
    var index = Number(event.currentTarget.dataset.index);
    if (!Number.isInteger(index) || index < 0 || index >= this.data.faqs.length) return;
    this.setData({
      expandedFaqIndex: this.data.expandedFaqIndex === index ? -1 : index
    });
  }
});
