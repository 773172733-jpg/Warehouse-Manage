const crypto = require('crypto');
const { ApiError, ERROR_CODES } = require('./errors.js');
const { validateRequestKey } = require('./validators.js');
const { COVER_EMOJIS } = require('./product-cover-constants.js');
const { validateAssetKey } = require('./product-image-utils.js');

const PRODUCT_LIMIT = 99999;
const STOCK_MAX = 999999999;
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 50;
const SEARCH_SOURCE_MAX_LENGTH = 40;
const SEARCH_FRAGMENT_MAX_LENGTH = 20;
const SEARCH_FRAGMENT_LIMIT_PER_FIELD = 40;
const SEARCH_KEYWORD_LIMIT = 136;
const PRODUCT_ID_PATTERN = /^[A-Za-z0-9_-]{8,80}$/;
const STOCK_STATUSES = ['normal', 'low', 'out'];
const COVER_TYPES = ['none', 'text', 'emoji', 'image'];
const COVER_BACKGROUNDS = [
  '#EAF6EF',
  '#F7F2E8',
  '#E9EDF5',
  '#F7EAEE',
  '#EDE8F2',
  '#EFEDE8',
  '#E6F0ED',
  '#F3EFE6'
];
const SERVER_GENERATED_FIELDS = ['normalizedName', 'normalizedCode', 'searchKeywords'];
const FORBIDDEN_PRODUCT_FIELDS = [
  'teamId',
  'warehouseId',
  'userId',
  'openId',
  'role',
  'createdBy',
  'updatedBy',
  'operatorId',
  'stock',
  'stockStatus',
  'stockVersion',
  'version',
  'productId',
  'warehouseProductId',
  'activeProductCount'
];
const CREATE_FIELDS = [
  'name',
  'productCode',
  'category',
  'unit',
  'brand',
  'specification',
  'description',
  'keywords',
  'coverType',
  'coverText',
  'coverEmoji',
  'coverAssetKey',
  'coverBackground',
  'minStock',
  'initialStock',
  'requestKey'
];
const PRODUCT_MAIN_FIELDS = [
  'name',
  'productCode',
  'category',
  'unit',
  'brand',
  'specification',
  'description',
  'keywords',
  'coverType',
  'coverText',
  'coverEmoji',
  'coverAssetKey',
  'coverBackground'
];
const UPDATE_FIELDS = PRODUCT_MAIN_FIELDS.concat([
  'productId',
  'expectedVersion',
  'minStock',
  'requestKey'
]);
const CATALOG_DELETE_FIELDS = ['productId', 'expectedVersion', 'reason', 'requestKey'];
const CATALOG_RESTORE_FIELDS = ['productId', 'expectedVersion', 'requestKey'];

function hasOwn(source, field) {
  return Object.prototype.hasOwnProperty.call(source, field);
}

function normalizeWhitespace(value) {
  const text = typeof value === 'string' ? value : '';
  return text.normalize('NFKC').trim().replace(/\s+/g, ' ');
}

function normalizeProductName(value) {
  return normalizeWhitespace(value).toLowerCase();
}

function normalizeProductCode(value) {
  return normalizeWhitespace(value).toLowerCase();
}

function normalizeSearchText(value) {
  return normalizeWhitespace(value)
    .toLowerCase()
    .replace(/[\s\-_/\\.\u00b7]+/g, '')
    .replace(/[^a-z0-9\u3400-\u9fff]/g, '');
}

function getCharacterLength(value) {
  return Array.from(value || '').length;
}

function validateText(value, options) {
  const text = normalizeWhitespace(value);
  const length = getCharacterLength(text);
  if ((options.required && !length) || length > options.maxLength) {
    throw new ApiError(options.code, options.message);
  }
  return text;
}

function validateSafeQuantity(value, code, message) {
  const number = value === '' || value === undefined || value === null ? 0 : Number(value);
  if (!Number.isSafeInteger(number) || number < 0 || number > STOCK_MAX) {
    throw new ApiError(code, message);
  }
  return number;
}

function buildSearchKeywords(source) {
  const candidates = [
    source.name,
    source.productCode,
    source.category,
    source.brand,
    source.specification,
    source.keywords
  ];
  const result = [];
  const seen = new Set();

  function append(value, maxLength) {
    const keyword = Array.from(value || '').slice(0, maxLength || 20).join('');
    if (!keyword || seen.has(keyword) || result.length >= SEARCH_KEYWORD_LIMIT) {
      return;
    }
    seen.add(keyword);
    result.push(keyword);
  }

  function appendLeadingPrefixes(value) {
    const characters = Array.from(normalizeSearchText(value))
      .slice(0, SEARCH_SOURCE_MAX_LENGTH);
    if (!characters.length || !/[a-z]/.test(characters[0])) return;
    const maxLength = Math.min(SEARCH_FRAGMENT_MAX_LENGTH, characters.length);
    for (let length = 1; length <= maxLength; length += 1) {
      append(characters.slice(0, length).join(''), SEARCH_FRAGMENT_MAX_LENGTH);
    }
  }

  function appendChineseFragments(value) {
    const runs = normalizeSearchText(value).match(/[\u3400-\u9fff]+/g) || [];
    let fragmentCount = 0;
    for (const run of runs) {
      const characters = Array.from(run).slice(0, SEARCH_SOURCE_MAX_LENGTH);
      const maxLength = Math.min(SEARCH_FRAGMENT_MAX_LENGTH, characters.length);
      for (let length = 2; length <= maxLength; length += 1) {
        for (let start = 0; start + length <= characters.length; start += 1) {
          if (fragmentCount >= SEARCH_FRAGMENT_LIMIT_PER_FIELD ||
              result.length >= SEARCH_KEYWORD_LIMIT) {
            return;
          }
          append(characters.slice(start, start + length).join(''), SEARCH_FRAGMENT_MAX_LENGTH);
          fragmentCount += 1;
        }
      }
    }
  }

  function appendNumericFragments(value) {
    const runs = normalizeSearchText(value).match(/\d+/g) || [];
    let fragmentCount = 0;
    for (const run of runs) {
      const characters = Array.from(run).slice(0, SEARCH_SOURCE_MAX_LENGTH);
      const maxLength = Math.min(SEARCH_FRAGMENT_MAX_LENGTH, characters.length);
      for (let length = 3; length <= maxLength; length += 1) {
        for (let start = 0; start + length <= characters.length; start += 1) {
          if (fragmentCount >= SEARCH_FRAGMENT_LIMIT_PER_FIELD ||
              result.length >= SEARCH_KEYWORD_LIMIT) {
            return;
          }
          append(characters.slice(start, start + length).join(''), SEARCH_FRAGMENT_MAX_LENGTH);
          fragmentCount += 1;
        }
      }
    }
  }

  // Reserve the limited keyword budget for every distinct Chinese character first.
  candidates.forEach((value) => {
    Array.from(normalizeSearchText(value))
      .slice(0, SEARCH_SOURCE_MAX_LENGTH)
      .filter((character) => /[\u3400-\u9fff]/.test(character))
      .forEach((character) => append(character, 1));
  });

  candidates.forEach((value) => {
    const normalized = normalizeProductName(value);
    append(normalized);
    append(normalizeSearchText(value), SEARCH_SOURCE_MAX_LENGTH);
  });
  candidates.forEach((value) => {
    normalizeProductName(value).split(/[\s,，/|;；]+/).forEach((part) => append(part));
  });

  [source.productCode, source.specification, source.name].forEach(appendLeadingPrefixes);
  candidates.forEach(appendChineseFragments);
  [source.productCode, source.specification, source.name].forEach(appendNumericFragments);

  return result;
}

function sanitizeCover(source, name) {
  const coverType = normalizeWhitespace(source.coverType || 'none').toLowerCase();
  if (!COVER_TYPES.includes(coverType)) {
    throw new ApiError(ERROR_CODES.INVALID_COVER, '请选择系统支持的封面类型。');
  }
  if (hasOwn(source, 'coverFileId') || hasOwn(source, 'localImagePath')) {
    throw new ApiError(ERROR_CODES.INVALID_COVER, '当前阶段不接受图片路径或fileID。');
  }
  if (coverType !== 'image' && hasOwn(source, 'coverAssetKey') && source.coverAssetKey) {
    throw new ApiError(ERROR_CODES.FORBIDDEN, '非图片封面不能指定图片资产。');
  }

  if (coverType === 'none') {
    return {
      coverType,
      coverText: '',
      coverEmoji: '',
      coverAssetKey: '',
      coverFileId: '',
      coverBackground: ''
    };
  }

  if (coverType === 'image') {
    return {
      coverType,
      coverText: '',
      coverEmoji: '',
      coverAssetKey: validateAssetKey(source.coverAssetKey),
      coverFileId: '',
      coverBackground: ''
    };
  }

  const coverBackground = normalizeWhitespace(source.coverBackground || COVER_BACKGROUNDS[0]).toUpperCase();
  if (!COVER_BACKGROUNDS.includes(coverBackground)) {
    throw new ApiError(ERROR_CODES.INVALID_COVER, '请选择系统支持的封面背景色。');
  }

  if (coverType === 'text') {
    const defaultText = Array.from(name)[0] || '';
    const coverText = normalizeWhitespace(source.coverText || defaultText);
    const length = getCharacterLength(coverText);
    if (length < 1 || length > 6) {
      throw new ApiError(ERROR_CODES.INVALID_COVER, '文字封面需要1至6个字符。');
    }
    return {
      coverType,
      coverText,
      coverEmoji: '',
      coverAssetKey: '',
      coverFileId: '',
      coverBackground
    };
  }

  const coverEmoji = normalizeWhitespace(source.coverEmoji);
  if (!COVER_EMOJIS.includes(coverEmoji)) {
    throw new ApiError(ERROR_CODES.INVALID_COVER, '请选择系统支持的emoji封面。');
  }
  return {
    coverType,
    coverText: '',
    coverEmoji,
    coverAssetKey: '',
    coverFileId: '',
    coverBackground
  };
}

function sanitizeProductMainFields(source, options) {
  const settings = options || {};
  const name = validateText(source.name, {
    required: true,
    maxLength: 40,
    code: ERROR_CODES.INVALID_PRODUCT_NAME,
    message: '产品名称需要1至40个字符。'
  });
  const productCode = validateText(source.productCode, {
    required: false,
    maxLength: 40,
    code: ERROR_CODES.INVALID_PRODUCT_CODE,
    message: '产品编号不能超过40个字符。'
  });
  const category = validateText(source.category || '其他', {
    required: true,
    maxLength: 20,
    code: ERROR_CODES.INVALID_CATEGORY,
    message: '产品分类需要1至20个字符。'
  });
  const unit = validateText(source.unit || '个', {
    required: true,
    maxLength: 10,
    code: ERROR_CODES.INVALID_UNIT,
    message: '产品单位需要1至10个字符。'
  });
  const brand = validateText(source.brand, {
    required: false,
    maxLength: 40,
    code: ERROR_CODES.INVALID_BRAND,
    message: '产品品牌不能超过40个字符。'
  });
  const specification = validateText(source.specification, {
    required: false,
    maxLength: 80,
    code: ERROR_CODES.INVALID_SPECIFICATION,
    message: '产品规格不能超过80个字符。'
  });
  const description = validateText(source.description, {
    required: false,
    maxLength: 200,
    code: ERROR_CODES.INVALID_DESCRIPTION,
    message: '产品介绍不能超过200个字符。'
  });
  const keywords = validateText(source.keywords, {
    required: false,
    maxLength: 100,
    code: ERROR_CODES.INVALID_INPUT,
    message: '搜索关键词不能超过100个字符。'
  });
  const input = {
    name,
    normalizedName: normalizeProductName(name),
    productCode,
    normalizedCode: normalizeProductCode(productCode),
    category,
    unit,
    brand,
    specification,
    description,
    keywords
  };
  input.searchKeywords = buildSearchKeywords(input);

  const coverFieldsPresent = ['coverType', 'coverText', 'coverEmoji', 'coverBackground']
    .some((field) => hasOwn(source, field));
  if (!settings.allowPreserveCover || coverFieldsPresent) {
    Object.assign(input, sanitizeCover(source, name));
  } else {
    input.preserveCover = true;
  }
  return input;
}

function sanitizeProductInput(rawInput) {
  const source = rawInput && typeof rawInput === 'object' ? rawInput : {};
  const forbidden = FORBIDDEN_PRODUCT_FIELDS.find((field) => hasOwn(source, field));
  if (forbidden) {
    throw new ApiError(ERROR_CODES.FORBIDDEN, '请求包含不能由客户端指定的身份或库存字段。');
  }
  const unknown = Object.keys(source).find((field) => {
    return !CREATE_FIELDS.includes(field) &&
      !SERVER_GENERATED_FIELDS.includes(field) &&
      field !== 'coverFileId' && field !== 'localImagePath';
  });
  if (unknown) {
    throw new ApiError(ERROR_CODES.FORBIDDEN, '请求包含不允许的产品字段。');
  }

  const mainFields = sanitizeProductMainFields(source);
  const requestKey = validateRequestKey(source.requestKey);
  const minStock = validateSafeQuantity(
    source.minStock,
    ERROR_CODES.INVALID_MIN_STOCK,
    '最低库存必须是非负安全整数。'
  );
  const initialStock = validateSafeQuantity(
    source.initialStock,
    ERROR_CODES.INVALID_STOCK_QUANTITY,
    '初始库存必须是非负安全整数。'
  );
  const input = Object.assign({}, mainFields, {
    minStock,
    initialStock,
    requestKey
  });
  return input;
}

function validateProductId(value, code, message) {
  const id = normalizeWhitespace(value);
  if (!PRODUCT_ID_PATTERN.test(id)) {
    throw new ApiError(code, message);
  }
  return id;
}

function sanitizeProductUpdateInput(rawInput) {
  const source = rawInput && typeof rawInput === 'object' ? rawInput : {};
  const unknown = Object.keys(source).find((field) => !UPDATE_FIELDS.includes(field));
  if (unknown) {
    throw new ApiError(ERROR_CODES.FORBIDDEN, '产品更新请求包含不允许的字段。');
  }
  const expectedVersion = Number(source.expectedVersion);
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
    throw new ApiError(ERROR_CODES.INVALID_PRODUCT_VERSION, '产品版本必须为正整数。');
  }
  const input = Object.assign(sanitizeProductMainFields(source, { allowPreserveCover: true }), {
    productId: validateProductId(source.productId, ERROR_CODES.PRODUCT_NOT_FOUND, '产品不存在。'),
    expectedVersion,
    requestKey: validateRequestKey(source.requestKey)
  });
  if (hasOwn(source, 'minStock')) {
    input.minStock = validateSafeQuantity(
      source.minStock,
      ERROR_CODES.INVALID_MIN_STOCK,
      '最低库存必须是非负安全整数。'
    );
  }
  return input;
}

function sanitizeWarehouseMutationInput(rawInput, allowReason) {
  const source = rawInput && typeof rawInput === 'object' ? rawInput : {};
  const allowed = allowReason
    ? ['warehouseProductId', 'reason', 'requestKey']
    : ['warehouseProductId', 'requestKey'];
  const unknown = Object.keys(source).find((field) => !allowed.includes(field));
  if (unknown) {
    throw new ApiError(ERROR_CODES.FORBIDDEN, '仓库产品操作请求包含不允许的字段。');
  }
  const input = {
    warehouseProductId: validateProductId(
      source.warehouseProductId,
      ERROR_CODES.PRODUCT_NOT_IN_WAREHOUSE,
      '当前仓库没有该产品。'
    ),
    requestKey: validateRequestKey(source.requestKey)
  };
  if (allowReason) {
    input.reason = validateText(source.reason, {
      required: false,
      maxLength: 100,
      code: ERROR_CODES.INVALID_INPUT,
      message: '移除原因不能超过100个字符。'
    });
  }
  return input;
}

function validateExpectedProductVersion(value) {
  const expectedVersion = Number(value);
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
    throw new ApiError(ERROR_CODES.INVALID_PRODUCT_VERSION, '产品版本必须为正整数。');
  }
  return expectedVersion;
}

function sanitizeCatalogDeleteInput(rawInput) {
  const source = rawInput && typeof rawInput === 'object' ? rawInput : {};
  const unknown = Object.keys(source).find((field) => !CATALOG_DELETE_FIELDS.includes(field));
  if (unknown) {
    throw new ApiError(ERROR_CODES.FORBIDDEN, '共享目录删除请求包含不允许的字段。');
  }
  return {
    productId: validateProductId(source.productId, ERROR_CODES.PRODUCT_NOT_FOUND, '产品不存在。'),
    expectedVersion: validateExpectedProductVersion(source.expectedVersion),
    reason: validateText(source.reason, {
      required: false,
      maxLength: 100,
      code: ERROR_CODES.INVALID_DELETE_REASON,
      message: '删除原因不能超过100个字符。'
    }),
    requestKey: validateRequestKey(source.requestKey)
  };
}

function sanitizeCatalogRestoreInput(rawInput) {
  const source = rawInput && typeof rawInput === 'object' ? rawInput : {};
  const unknown = Object.keys(source).find((field) => !CATALOG_RESTORE_FIELDS.includes(field));
  if (unknown) {
    throw new ApiError(ERROR_CODES.FORBIDDEN, '共享目录恢复请求包含不允许的字段。');
  }
  return {
    productId: validateProductId(source.productId, ERROR_CODES.PRODUCT_NOT_FOUND, '产品不存在。'),
    expectedVersion: validateExpectedProductVersion(source.expectedVersion),
    requestKey: validateRequestKey(source.requestKey)
  };
}

function validateRemovedProductListInput(rawInput) {
  const source = rawInput && typeof rawInput === 'object' ? rawInput : {};
  const allowed = ['keyword', 'category', 'cursor', 'pageSize', 'sort'];
  const unknown = Object.keys(source).find((field) => !allowed.includes(field));
  if (unknown) {
    throw new ApiError(ERROR_CODES.FORBIDDEN, '回收站列表请求包含不允许的字段。');
  }
  return validateProductListInput(source);
}

function validateDeletedCatalogListInput(rawInput) {
  const source = rawInput && typeof rawInput === 'object' ? rawInput : {};
  const allowed = ['keyword', 'category', 'cursor', 'pageSize'];
  const unknown = Object.keys(source).find((field) => !allowed.includes(field));
  if (unknown) {
    throw new ApiError(ERROR_CODES.FORBIDDEN, '共享目录回收站请求包含不允许的字段。');
  }
  return validateProductListInput(source);
}

function stableSerialize(value) {
  if (Array.isArray(value)) {
    return `[${value.map(stableSerialize).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => {
      return `${JSON.stringify(key)}:${stableSerialize(value[key])}`;
    }).join(',')}}`;
  }
  return JSON.stringify(value);
}

function createProductRequestHash(input) {
  const payload = Object.assign({}, input);
  delete payload.requestKey;
  return crypto.createHash('sha256').update(stableSerialize(payload)).digest('hex');
}

function createMutationRequestHash(action, scope, input) {
  const payload = Object.assign({}, input);
  delete payload.requestKey;
  return crypto.createHash('sha256').update(stableSerialize({
    action,
    scope,
    input: payload
  })).digest('hex');
}

function computeStockStatus(stock, minStock) {
  if (!Number.isSafeInteger(stock) || stock < 0 || !Number.isSafeInteger(minStock) || minStock < 0) {
    throw new ApiError(ERROR_CODES.INVALID_STOCK_QUANTITY, '库存和最低库存必须是非负安全整数。');
  }
  if (stock <= 0) {
    return 'out';
  }
  if (stock <= minStock) {
    return 'low';
  }
  return 'normal';
}

function assertProductCountWithinLimit(value) {
  const activeProductCount = Number.isSafeInteger(value) && value >= 0 ? value : 0;
  if (activeProductCount >= PRODUCT_LIMIT) {
    throw new ApiError(ERROR_CODES.PRODUCT_LIMIT_REACHED, '团队产品数量已达到99,999个上限。');
  }
  return activeProductCount;
}

function buildCoverSummary(product) {
  return {
    type: product.coverType || 'none',
    text: product.coverText || '',
    emoji: product.coverEmoji || '',
    assetKey: product.coverAssetKey || '',
    fileId: product.coverFileId || '',
    background: product.coverBackground || ''
  };
}

function buildPublicCover(product, imageAccess) {
  const type = product.coverType || 'none';
  const access = imageAccess && typeof imageAccess === 'object' ? imageAccess : {};
  return {
    type,
    text: product.coverText || '',
    emoji: product.coverEmoji || '',
    background: product.coverBackground || '',
    imageUrl: type === 'image' && access.imageAvailable ? access.imageUrl || '' : '',
    imageUrlExpiresAt: type === 'image' && access.imageAvailable
      ? access.imageUrlExpiresAt || null
      : null,
    imageAvailable: Boolean(type === 'image' && access.imageAvailable && access.imageUrl)
  };
}

function encodeBase64Url(value) {
  return Buffer.from(value, 'utf8').toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function decodeBase64Url(value) {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padding = normalized.length % 4 ? '='.repeat(4 - (normalized.length % 4)) : '';
  return Buffer.from(normalized + padding, 'base64').toString('utf8');
}

function getDateMillis(value) {
  const date = value instanceof Date ? value : new Date(value);
  const millis = date.getTime();
  return Number.isFinite(millis) ? millis : NaN;
}

function encodeProductCursor(document, queryHash) {
  const updatedAt = getDateMillis(document && document.updatedAt);
  const id = document && document._id;
  if (!Number.isFinite(updatedAt) || !PRODUCT_ID_PATTERN.test(id || '')) {
    return null;
  }
  const cursor = { v: 1, u: updatedAt, i: id, s: 'updated_desc' };
  if (queryHash) cursor.q = queryHash;
  return encodeBase64Url(JSON.stringify(cursor));
}

function decodeProductCursor(value) {
  if (!value) {
    return null;
  }
  if (typeof value !== 'string' || value.length > 512 || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new ApiError(ERROR_CODES.INVALID_CURSOR, '分页游标无效，请重新加载。');
  }
  try {
    const cursor = JSON.parse(decodeBase64Url(value));
    if (cursor.v !== 1 || cursor.s !== 'updated_desc' ||
        !Number.isSafeInteger(cursor.u) || cursor.u < 0 ||
        !PRODUCT_ID_PATTERN.test(cursor.i || '') ||
        (cursor.q !== undefined && !/^[a-f0-9]{16}$/.test(cursor.q))) {
      throw new Error('invalid cursor');
    }
    return {
      updatedAt: new Date(cursor.u),
      id: cursor.i,
      queryHash: cursor.q || ''
    };
  } catch (error) {
    throw new ApiError(ERROR_CODES.INVALID_CURSOR, '分页游标无效，请重新加载。');
  }
}

function validateProductListInput(rawInput) {
  const source = rawInput && typeof rawInput === 'object' ? rawInput : {};
  const allowed = [
    'keyword',
    'category',
    'stockStatus',
    'cursor',
    'pageSize',
    'sort',
    'includeSummary'
  ];
  const unknown = Object.keys(source).find((field) => !allowed.includes(field));
  if (unknown) {
    throw new ApiError(ERROR_CODES.FORBIDDEN, '产品列表请求包含不允许的字段。');
  }
  const pageSize = source.pageSize === undefined ? DEFAULT_PAGE_SIZE : Number(source.pageSize);
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > MAX_PAGE_SIZE) {
    throw new ApiError(ERROR_CODES.INVALID_PAGE_SIZE, '每页数量需要在1至50之间。');
  }
  const keyword = normalizeProductName(source.keyword);
  if (getCharacterLength(keyword) > SEARCH_SOURCE_MAX_LENGTH) {
    throw new ApiError(ERROR_CODES.INVALID_INPUT, '搜索关键词不能超过40个字符。');
  }
  const category = normalizeWhitespace(source.category);
  if (getCharacterLength(category) > 20) {
    throw new ApiError(ERROR_CODES.INVALID_CATEGORY, '产品分类不能超过20个字符。');
  }
  const stockStatus = normalizeWhitespace(source.stockStatus).toLowerCase();
  if (stockStatus && !STOCK_STATUSES.includes(stockStatus)) {
    throw new ApiError(ERROR_CODES.INVALID_ALERT_TYPE, '库存预警类型无效。');
  }
  const sort = normalizeWhitespace(source.sort || 'updated_desc');
  if (sort !== 'updated_desc') {
    throw new ApiError(ERROR_CODES.INVALID_INPUT, '当前仅支持按更新时间倒序。');
  }
  if (source.includeSummary !== undefined && typeof source.includeSummary !== 'boolean') {
    throw new ApiError(ERROR_CODES.INVALID_INPUT, '库存统计参数无效。');
  }
  const searchToken = normalizeSearchText(source.keyword);
  const queryHash = crypto.createHash('sha256')
    .update(stableSerialize({ keyword, searchToken, category, stockStatus, sort }))
    .digest('hex')
    .slice(0, 16);
  const cursor = decodeProductCursor(source.cursor);
  if (cursor && cursor.queryHash && cursor.queryHash !== queryHash) {
    throw new ApiError(ERROR_CODES.INVALID_CURSOR, '分页游标与当前搜索或筛选条件不一致。');
  }
  return {
    keyword,
    searchToken,
    category,
    stockStatus,
    cursor,
    queryHash,
    pageSize,
    sort,
    includeSummary: source.includeSummary === true
  };
}

function validateSearchRebuildInput(rawInput) {
  const source = rawInput && typeof rawInput === 'object' ? rawInput : {};
  const allowed = ['cursor', 'pageSize'];
  const unknown = Object.keys(source).find((field) => !allowed.includes(field));
  if (unknown) {
    throw new ApiError(ERROR_CODES.FORBIDDEN, '搜索字段重建请求包含不允许的字段。');
  }
  const pageSize = source.pageSize === undefined ? DEFAULT_PAGE_SIZE : Number(source.pageSize);
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > MAX_PAGE_SIZE) {
    throw new ApiError(ERROR_CODES.INVALID_PAGE_SIZE, '每批数量需要在1至50之间。');
  }
  return {
    cursor: decodeProductCursor(source.cursor),
    pageSize
  };
}

function validateProductDetailInput(rawInput) {
  const source = rawInput && typeof rawInput === 'object' ? rawInput : {};
  const allowed = ['productId', 'warehouseProductId'];
  const unknown = Object.keys(source).find((field) => !allowed.includes(field));
  if (unknown) {
    throw new ApiError(ERROR_CODES.FORBIDDEN, '产品详情请求包含不允许的字段。');
  }
  const productId = normalizeWhitespace(source.productId);
  const warehouseProductId = normalizeWhitespace(source.warehouseProductId);
  if (Boolean(productId) === Boolean(warehouseProductId)) {
    throw new ApiError(ERROR_CODES.INVALID_INPUT, '请且仅请提供一个产品标识。');
  }
  const selected = productId || warehouseProductId;
  if (!PRODUCT_ID_PATTERN.test(selected)) {
    throw new ApiError(ERROR_CODES.PRODUCT_NOT_FOUND, '产品不存在。');
  }
  return { productId, warehouseProductId };
}

function getProductPermissionFlags(role) {
  const canWrite = role === 'owner' || role === 'admin';
  return {
    canEdit: canWrite,
    canOperateStock: canWrite,
    canRemove: canWrite
  };
}

function presentProduct(product, imageAccess) {
  return product ? {
    id: product._id,
    name: product.name,
    productCode: product.productCode || '',
    category: product.category || '',
    unit: product.unit || '',
    brand: product.brand || '',
    specification: product.specification || '',
    description: product.description || '',
    keywords: product.keywords || '',
    cover: buildPublicCover(product, imageAccess),
    version: product.version,
    status: product.status,
    createdAt: product.createdAt || null,
    updatedAt: product.updatedAt || null
  } : null;
}

function presentWarehouseProduct(warehouseProduct, imageAccess, product) {
  if (!warehouseProduct) {
    return null;
  }
  const authoritativeProduct = product &&
    product._id === warehouseProduct.productId &&
    product.teamId === warehouseProduct.teamId &&
    product.status === 'active'
    ? product
    : null;
  const cover = authoritativeProduct
    ? buildPublicCover(authoritativeProduct, imageAccess)
    : buildPublicCover({
      coverType: warehouseProduct.coverSummarySnapshot && warehouseProduct.coverSummarySnapshot.type,
      coverText: warehouseProduct.coverSummarySnapshot && warehouseProduct.coverSummarySnapshot.text,
      coverEmoji: warehouseProduct.coverSummarySnapshot && warehouseProduct.coverSummarySnapshot.emoji,
      coverBackground: warehouseProduct.coverSummarySnapshot && warehouseProduct.coverSummarySnapshot.background
    }, imageAccess);
  return {
    id: warehouseProduct._id,
    productId: warehouseProduct.productId,
    name: warehouseProduct.productNameSnapshot,
    productCode: warehouseProduct.productCodeSnapshot || '',
    category: warehouseProduct.categorySnapshot || '',
    unit: warehouseProduct.unitSnapshot || '',
    brand: warehouseProduct.brandSnapshot || '',
    specification: warehouseProduct.specificationSnapshot || '',
    cover,
    stock: warehouseProduct.stock,
    minStock: warehouseProduct.minStock,
    stockStatus: computeStockStatus(warehouseProduct.stock, warehouseProduct.minStock),
    productVersion: warehouseProduct.productVersion,
    stockVersion: warehouseProduct.stockVersion,
    updatedAt: warehouseProduct.updatedAt || null
  };
}

function presentRemovedProduct(product, warehouseProduct, role, imageAccess) {
  const authoritative = product && product.status === 'active' ? product : null;
  const source = authoritative || {
    name: warehouseProduct.productNameSnapshot,
    productCode: warehouseProduct.productCodeSnapshot,
    category: warehouseProduct.categorySnapshot,
    unit: warehouseProduct.unitSnapshot,
    coverType: warehouseProduct.coverSummarySnapshot && warehouseProduct.coverSummarySnapshot.type,
    coverText: warehouseProduct.coverSummarySnapshot && warehouseProduct.coverSummarySnapshot.text,
    coverEmoji: warehouseProduct.coverSummarySnapshot && warehouseProduct.coverSummarySnapshot.emoji,
    coverAssetKey: warehouseProduct.coverSummarySnapshot && warehouseProduct.coverSummarySnapshot.assetKey,
    coverFileId: warehouseProduct.coverSummarySnapshot && warehouseProduct.coverSummarySnapshot.fileId,
    coverBackground: warehouseProduct.coverSummarySnapshot && warehouseProduct.coverSummarySnapshot.background
  };
  return {
    warehouseProductId: warehouseProduct._id,
    productId: warehouseProduct.productId,
    name: source.name || '未命名产品',
    productCode: source.productCode || '',
    category: source.category || '',
    unit: source.unit || '',
    cover: buildPublicCover(source, imageAccess),
    removedAt: warehouseProduct.removedAt || null,
    removalReason: warehouseProduct.removalReason || '',
    canRestore: Boolean(authoritative && warehouseProduct.stock === 0),
    catalogStatus: product ? product.status : 'missing',
    productVersion: product && Number.isSafeInteger(product.version) ? product.version : null,
    activeWarehouseCount: product && Number.isSafeInteger(product.activeWarehouseCount)
      ? product.activeWarehouseCount
      : null,
    canDeleteCatalog: Boolean(
      role === 'owner' &&
      authoritative &&
      warehouseProduct.status === 'removed' &&
      warehouseProduct.stock === 0 &&
      product.activeWarehouseCount === 0
    )
  };
}

function presentDeletedCatalogProduct(product, role, imageAccess) {
  if (!product) return null;
  return {
    productId: product._id,
    name: product.name || '未命名产品',
    productCode: product.productCode || '',
    category: product.category || '',
    unit: product.unit || '',
    brand: product.brand || '',
    specification: product.specification || '',
    cover: buildPublicCover(product, imageAccess),
    deletedAt: product.deletedAt || null,
    deletionReason: product.deletionReason || '',
    version: Number.isSafeInteger(product.version) ? product.version : null,
    activeWarehouseCount: Number.isSafeInteger(product.activeWarehouseCount)
      ? product.activeWarehouseCount
      : null,
    canRestore: Boolean(
      role === 'owner' &&
      product.status === 'deleted' &&
      product.activeWarehouseCount === 0
    )
  };
}

function presentStockRecord(record) {
  return record ? {
    id: record._id,
    productId: record.productId,
    warehouseProductId: record.warehouseProductId,
    productName: record.productNameSnapshot,
    productCode: record.productCodeSnapshot || '',
    unit: record.unitSnapshot || '',
    type: record.type,
    changeQuantity: record.changeQuantity,
    beforeStock: record.beforeStock,
    afterStock: record.afterStock,
    reason: record.reason || '',
    sourceOrDestination: record.sourceOrDestination || '',
    remark: record.remark || '',
    operatorName: record.operatorNameSnapshot || '',
    createdAt: record.createdAt || null
  } : null;
}

module.exports = {
  PRODUCT_LIMIT,
  STOCK_MAX,
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  SEARCH_SOURCE_MAX_LENGTH,
  SEARCH_FRAGMENT_MAX_LENGTH,
  SEARCH_FRAGMENT_LIMIT_PER_FIELD,
  SEARCH_KEYWORD_LIMIT,
  normalizeWhitespace,
  normalizeProductName,
  normalizeProductCode,
  normalizeSearchText,
  buildSearchKeywords,
  sanitizeProductMainFields,
  sanitizeProductInput,
  sanitizeProductUpdateInput,
  sanitizeWarehouseMutationInput,
  sanitizeCatalogDeleteInput,
  sanitizeCatalogRestoreInput,
  createProductRequestHash,
  createMutationRequestHash,
  computeStockStatus,
  assertProductCountWithinLimit,
  buildCoverSummary,
  buildPublicCover,
  encodeProductCursor,
  decodeProductCursor,
  validateProductListInput,
  validateSearchRebuildInput,
  validateRemovedProductListInput,
  validateDeletedCatalogListInput,
  validateProductDetailInput,
  getProductPermissionFlags,
  presentProduct,
  presentWarehouseProduct,
  presentRemovedProduct,
  presentDeletedCatalogProduct,
  presentStockRecord
};
