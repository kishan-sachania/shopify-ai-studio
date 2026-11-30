import { ExtractedProduct, ProductPushStatus } from '@/types/product';
import { getShopifyConfig, executeGraphQL } from '@/lib/shopify/client';
import { getShopifyClientForWorkspace } from '@/lib/shopify/workspaceClient';
import {
  cleanNoSpace,
  splitShopifyTitle,
  matchesTitle,
  matchesFlavor,
  matchesProduct,
  matchesVendor,
} from './productMatcher';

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

function checkNicotineOptions(variants: any[], flavor: string): boolean {
  const normFlavor = cleanNoSpace(flavor || '');

  const flavorVariants = variants.filter((v: any) => {
    const vTokens = cleanNoSpace(v.title || '');
    if (normFlavor && (vTokens.includes(normFlavor) || normFlavor.includes(vTokens))) {
      return true;
    }
    const opts = v.selectedOptions || [];
    return opts.some((o: any) => {
      const valTokens = cleanNoSpace(o.value || '');
      return normFlavor && (valTokens.includes(normFlavor) || normFlavor.includes(valTokens));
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
  const shopTitle = shopifyNode.title || '';
  const variants = shopifyNode.variants?.nodes || [];
  const flavor = item.variant_or_flavor || '';
  const hasFlavor = matchesFlavor(flavor, shopTitle, variants);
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

    const action = (item.action || '').toLowerCase();
    const isNew =
      action.includes('add flavor') ||
      action.includes('add flaour') ||
      action.includes('add brand') ||
      action.includes('add new brand') ||
      action.includes('create product') ||
      action.includes('new product');

    let matched = storeProducts.find((node: any) => matchesProduct(item, node));

    if (!matched && !isNew) {
      matched = storeProducts.find(
        (node: any) =>
          matchesVendor(item.vendor, node.vendor) &&
          matchesTitle(item.title, node.title || '')
      );
    }

    if (!matched) {
      const searchTerms: string[] = [];
      const flavorTerm = (item.variant_or_flavor || '')
        .replace(/[\u2010-\u2015\u2212\-_/()&+,.]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      const titleTerm = (item.title || '')
        .replace(/[\u2010-\u2015\u2212\-_/()&+,.]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

      if (titleTerm && flavorTerm) {
        searchTerms.push(`${titleTerm} ${flavorTerm}`);
      }
      if (titleTerm) {
        searchTerms.push(titleTerm);
      }
      if (flavorTerm) {
        searchTerms.push(flavorTerm);
      }

      for (const query of searchTerms) {
        if (matched) break;
        let nodes: any[] = [];
        if (queryCache.has(query)) {
          nodes = queryCache.get(query) || [];
        } else {
          try {
            const res = await runner.execute<any>(SEARCH_SHOPIFY_PRODUCT_QUERY, {
              query,
            });
            nodes = res?.data?.products?.nodes || res?.products?.nodes || [];
            queryCache.set(query, nodes);
          } catch {
            nodes = [];
          }
        }

        matched = nodes.find((node: any) => matchesProduct(item, node));
        if (!matched && !isNew) {
          matched = nodes.find(
            (node: any) =>
              matchesVendor(item.vendor, node.vendor) &&
              matchesTitle(item.title, node.title || '')
          );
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
