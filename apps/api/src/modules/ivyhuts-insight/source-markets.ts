import type { AppContext } from '../../app-context';
import { SourceMarketService } from '../market-flows/flows.service';

/** Public figures are asked for with the same injectable fetch the other external services use. */
export const sourceMarkets = (ctx: AppContext) => new SourceMarketService(ctx.services.fetchImpl, ctx.logger);
