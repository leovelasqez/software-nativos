import type { Shift } from './pos/store.ts';
import type { SaleV2, RefundV2, PaymentCorrection } from './orders-domain.ts';
import type { CashMovement } from './pos-domain.ts';

export interface SharedShift {
  shift: Shift;
  sales: SaleV2[];
  refunds: RefundV2[];
  cashMovements: CashMovement[];
  /** Opcional: servidores anteriores no lo envían. */
  paymentCorrections?: PaymentCorrection[];
  tip: string;
  shipping: string;
}
