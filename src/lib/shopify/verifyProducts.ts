import { ExtractedProduct, ProductPushStatus } from '@/types/product';
import { getShopifyConfig, executeGraphQL } from '@/lib/shopify/client';
import { getShopifyClientForWorkspace } from '@/lib/shopify/workspaceClient';

const GET_ALL_SHOPIFY_PRODUCTS_QUERY = `
  query GetAllShopifyProducts($first: Int!, $after: String) {
    products(first: $first, after: $after, sortKey: UPDATED_AT, reverse: true) {
      pageInfo {
        hasNextPage
        endCursor
      }
      nodes {
        id
        title
        handle
        status
        vendor
        variants(first: 100) {
          nodes {
            id
            title
            selectedOptions {
              name
              value
            }
          }
        }
      }
    }
  }
`;

const SEARCH_SHOPIFY_PRODUCT_QUERY = `
  query SearchShopifyProduct($query: String!) {
    products(first: 15, query: $query) {
      nodes {
        id
        title
        handle
        status
        vendor
        variants(first: 100) {
          nodes {
            id
            title
            selectedOptions {
              name
              value
            }
          }
        }
      }
    }
  }
`;

function cleanNoSpace(str: string): string {
  return (str || '')
    .toLowerCase()
    .replace(/\bfb\s+beast\b/g, 'flavourbeast')
    .replace(/\bfb\b/g, 'flavourbeast')
    .replace(/drip\s*'?\s*n/g, 'dripn')
    .replace(/geek\s*bar/g, 'geekbar')
    .replace(/level\s*x/g, 'levelx')
    .replace(/[^a-z0-9]/g, '');
}

function normalize(str: string): string {
  return str
    .toLowerCase()
    .replace(/\bfb\s+beast\b/g, 'flavour beast')
    .replace(/\bfb\b/g, 'flavour beast')
    .replace(/drip\s*'?\s*n/g, 'dripn')
    .replace(/geek\s*bar/g, 'geekbar')
    .replace(/level\s*x/g, 'levelx')
    .replace(/[\u2010-\u2015\u2212\-_/()&+,.]/g, ' ')
    .replace(/[^a-z0-9\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isGenericFlavor(flavor: string): boolean {
  const f = normalize(flavor);
  return (
    !f ||
    f === 'no color option single product' ||
    f === 'all existing flavors list not provided' ||
    f === 'all flavors' ||
    f === 'default title' ||
    f === 'standard product'
  );
}

function tokenize(str: string): string[] {
  return str
    .split(' ')
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s !== 'x');
}

function getModelTokens(tokens: string[]): string[] {
  return tokens.filter((t) => /\d/.test(t) && !/^\d+(mg|ml)$/.test(t));
}

function matchesVendor(itemVendor?: string, shopVendor?: string): boolean {
  const v1 = cleanNoSpace(itemVendor || '');
  const v2 = cleanNoSpace(shopVendor || '');
  if (!v1 || !v2) {
    return true;
  }
  if (v1 === v2 || v1.includes(v2) || v2.includes(v1)) {
    return true;
  }
  if (
    (v1.includes('levelx') || v1.includes('flavourbeast')) &&
    (v2.includes('levelx') || v2.includes('flavourbeast'))
  ) {
    return true;
  }
  return false;
}

function matchesShopifyProduct(item: ExtractedProduct, shopifyNode: any): boolean {
  if (!matchesVendor(item.vendor, shopifyNode.vendor)) {
    return false;
  }

  const itemClean = cleanNoSpace(item.title);
  const shopClean = cleanNoSpace(shopifyNode.title || '');

  if (!itemClean || !shopClean) {
    return false;
  }

  if (itemClean === shopClean || shopClean.includes(itemClean) || itemClean.includes(shopClean)) {
    return true;
  }

  const itemTokens = tokenize(normalize(item.title));
  const shopTokens = new Set(tokenize(normalize(shopifyNode.title || '')));

  return itemTokens.length > 0 && itemTokens.every((token) => shopTokens.has(token));
}

function checkVariantFlavor(variants: any[], flavor: string, shopTitle: string): boolean {
  if (isGenericFlavor(flavor)) {
    return true;
  }

  const flavorClean = cleanNoSpace(flavor);
  if (!flavorClean) {
    return true;
  }

  const shopClean = cleanNoSpace(shopTitle);
  if (shopClean.includes(flavorClean) || flavorClean.includes(shopClean)) {
    return true;
  }

  for (const v of variants) {
    const vClean = cleanNoSpace(v.title || '');
    if (vClean && (vClean.includes(flavorClean) || flavorClean.includes(vClean))) {
      return true;
    }
    const opts = v.selectedOptions || [];
    for (const o of opts) {
      const optClean = cleanNoSpace(o.value || '');
      if (optClean && (optClean.includes(flavorClean) || flavorClean.includes(optClean))) {
        return true;
      }
    }
  }

  const flavorTokens = tokenize(normalize(flavor));
  const matchesTokens = (tokens: string[]) => {
    if (tokens.length === 0) return false;
    const meaningful = tokens.filter((t) => t !== 'default' && t !== 'title' && t !== 'standard' && t !== 'product');
    if (meaningful.length === 0) return false;

    if (flavorTokens.every((f) => meaningful.includes(f))) return true;
    if (meaningful.every((t) => flavorTokens.includes(t))) return true;
    return flavorTokens.some((f) => meaningful.includes(f));
  };

  const shopTokens = tokenize(normalize(shopTitle));
  if (matchesTokens(shopTokens)) {
    return true;
  }

  return variants.some((v: any) => {
    const vTokens = tokenize(normalize(v.title || ''));
    if (matchesTokens(vTokens)) {
      return true;
    }
    const opts = v.selectedOptions || [];
    return opts.some((o: any) => {
      const valTokens = tokenize(normalize(o.value || ''));
      return matchesTokens(valTokens);
    });
  });
}

function checkNicotineOptions(variants: any[], flavor: string): boolean {
  const normFlavor = normalize(flavor || '');
  const flavorTokens = tokenize(normFlavor);

  const flavorVariants = variants.filter((v: any) => {
    const vTokens = tokenize(normalize(v.title || ''));
    if (flavorTokens.length > 0 && (flavorTokens.every((f) => vTokens.includes(f)) || flavorTokens.some((f) => vTokens.includes(f)))) {
      return true;
    }
    const opts = v.selectedOptions || [];
    return opts.some((o: any) => {
      const valTokens = tokenize(normalize(o.value || ''));
      return flavorTokens.length > 0 && (flavorTokens.every((f) => valTokens.includes(f)) || flavorTokens.some((f) => valTokens.includes(f)));
    });
  });

  const targetVariants = flavorVariants.length > 0 ? flavorVariants : variants;

  const has0mg = targetVariants.some((v: any) => {
    const str = `${v.title || ''} ${(v.selectedOptions || []).map((o: any) => o.value).join(' ')}`.toLowerCase();
    return /\b0\s*mg\b/.test(str) || /\b0mg\b/.test(str);
  });

  const has10mg = targetVariants.some((v: any) => {
    const str = `${v.title || ''} ${(v.selectedOptions || []).map((o: any) => o.value).join(' ')}`.toLowerCase();
    return /\b10\s*mg\b/.test(str) || /\b10mg\b/.test(str);
  });

  return has0mg && has10mg;
}

function evaluateProductStatus(item: ExtractedProduct, shopifyNode: any): ProductPushStatus {
  const variants = shopifyNode.variants?.nodes || [];
  const flavor = item.variant_or_flavor || '';
  const hasFlavor = checkVariantFlavor(variants, flavor, shopifyNode.title || '');
  const action = (item.action || '').toLowerCase();
  const taskStatus = (item.task_status || '').toLowerCase();

  if (taskStatus === 'pushed' || hasFlavor) {
    return 'PUSHED';
  }

  const isNewProduct =
    action.includes('add flavor') ||
    action.includes('add flaour') ||
    action.includes('add brand') ||
    action.includes('add new brand') ||
    action.includes('create product') ||
    action.includes('new product');

  if (isNewProduct) {
    return 'READY';
  }

  const isVariantUpdate =
    action.includes('variant') ||
    action.includes('varient') ||
    action.includes('update existing') ||
    action.includes('update');

  if (isVariantUpdate) {
    return 'NEEDS_UPDATE';
  }

  return 'READY';
}

async function getExecutor(workspaceId?: string | null) {
  try {
    const wsClient = await getShopifyClientForWorkspace(workspaceId || '');
    return {
      shopDomain: wsClient.shopDomain,
      execute: wsClient.executeGraphQL,
      source: `workspace_oauth (${wsClient.shopDomain})`,
    };
  } catch {
  }

  try {
    const config = getShopifyConfig();
    return {
      shopDomain: config.shopDomain,
      execute: executeGraphQL,
      source: `.env fallback (${config.shopDomain})`,
    };
  } catch {
    return null;
  }
}

export async function verifyProductsWithShopify(
  products: ExtractedProduct[],
  workspaceId?: string | null
): Promise<{ verified: ExtractedProduct[]; shopifyStoreProducts: any[]; targetStore?: string; connectionSource?: string }> {
  const runner = await getExecutor(workspaceId);

  let storeProducts: any[] = [];
  if (runner) {
    try {
      let cursor: string | null = null;
      let hasNextPage = true;
      let pageCount = 0;

      while (hasNextPage && pageCount < 8) {
        pageCount++;
        const storeRes: any = await runner.execute(GET_ALL_SHOPIFY_PRODUCTS_QUERY, {
          first: 250,
          after: cursor,
        });

        const productData = storeRes?.data?.products || storeRes?.products;
        const nodes = productData?.nodes || [];
        storeProducts.push(...nodes);

        hasNextPage = Boolean(productData?.pageInfo?.hasNextPage);
        cursor = productData?.pageInfo?.endCursor || null;

        if (!cursor || nodes.length === 0) break;
      }
    } catch (err: any) {
      console.error('Failed to retrieve Shopify store products:', err.message || err);
    }
  }

  if (!products || products.length === 0) {
    return {
      verified: [],
      shopifyStoreProducts: storeProducts,
      targetStore: runner?.shopDomain,
      connectionSource: runner?.source,
    };
  }

  const queryCache = new Map<string, any[]>();

  const verifyItem = async (item: ExtractedProduct): Promise<ExtractedProduct> => {
    if (!runner || !item.title) {
      return item;
    }

    const hasFlavorMatch = (node: any) =>
      checkVariantFlavor(node.variants?.nodes || [], item.variant_or_flavor || '', node.title || '');

    let matched = item.variant_or_flavor
      ? storeProducts.find((node: any) => matchesShopifyProduct(item, node) && hasFlavorMatch(node))
      : undefined;

    if (!matched) {
      matched = storeProducts.find((node: any) => matchesShopifyProduct(item, node));
    }

    if (!matched || (item.variant_or_flavor && !hasFlavorMatch(matched))) {
      const fullSearch = item.variant_or_flavor && !cleanNoSpace(item.title).includes(cleanNoSpace(item.variant_or_flavor))
        ? `${item.title} ${item.variant_or_flavor}`
        : item.title;
      const cleanSearch = (fullSearch || '')
        .replace(/[\u2010-\u2015\u2212\-_/()&+,.]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (cleanSearch) {
        let nodes: any[] = [];
        if (queryCache.has(cleanSearch)) {
          nodes = queryCache.get(cleanSearch) || [];
        } else {
          try {
            const res = await runner.execute<any>(SEARCH_SHOPIFY_PRODUCT_QUERY, {
              query: cleanSearch,
            });
            nodes = res?.data?.products?.nodes || res?.products?.nodes || [];
            queryCache.set(cleanSearch, nodes);
          } catch {
            nodes = [];
          }
        }
        const exactFlavorNode = item.variant_or_flavor
          ? nodes.find((node: any) => matchesShopifyProduct(item, node) && hasFlavorMatch(node))
          : undefined;
        if (exactFlavorNode) {
          matched = exactFlavorNode;
        } else if (!matched) {
          matched = nodes.find((node: any) => matchesShopifyProduct(item, node));
        }
      }
    }

    if (!matched) {
      return {
        ...item,
        status: 'READY',
        shopifyId: undefined,
        shopifyHandle: undefined,
        shopify_product_url: undefined,
        lastPushedAt: undefined,
      };
    }

    const status = evaluateProductStatus(item, matched);
    const numericId = matched.id.replace('gid://shopify/Product/', '');
    const productUrl = runner.shopDomain
      ? `https://${runner.shopDomain}/admin/products/${numericId}`
      : item.shopify_product_url;

    if (status === 'READY') {
      return {
        ...item,
        status: 'READY',
        shopifyId: undefined,
        shopifyHandle: undefined,
        shopify_product_url: undefined,
        lastPushedAt: undefined,
      };
    }

    return {
      ...item,
      status,
      shopifyId: matched.id,
      shopifyHandle: matched.handle,
      lastPushedAt: status === 'PUSHED' ? (item.lastPushedAt || new Date().toISOString()) : item.lastPushedAt,
      shopify_product_url: productUrl,
    };
  };

  const results: ExtractedProduct[] = [];
  const chunkSize = 10;

  for (let i = 0; i < products.length; i += chunkSize) {
    const chunk = products.slice(i, i + chunkSize);
    const chunkResults = await Promise.all(chunk.map((prod) => verifyItem(prod)));
    results.push(...chunkResults);
  }

  return {
    verified: results,
    shopifyStoreProducts: storeProducts,
    targetStore: runner?.shopDomain,
    connectionSource: runner?.source,
  };
}
