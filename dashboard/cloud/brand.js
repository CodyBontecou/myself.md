// The name this host shows (core/brands.js). The Worker marks the page with data-brand on
// cloud.healthmd.app (docs/cloud/hosts.md, "Brand per host"); myself.md has none and keeps its own.
import { brandOf } from '../../core/brands.js';

export const brand = brandOf(
  typeof document === 'undefined' ? null : document.documentElement.dataset.brand,
);
