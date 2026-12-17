jest.mock('nanoid', () => ({ nanoid: () => 'TESTID00' }));

import { NotFoundException } from '@nestjs/common';
import { OrderService } from './order.service';
import { AddressService } from 'src/modules/user/addresses/address.service';
import { AddressableTypeEnum } from 'src/shared/enums';
import { FulfillmentTypeEnum } from 'src/shared';

describe('checkout rules', () => {
  const service: any = Object.create(OrderService.prototype);

  describe('fulfillment mode', () => {
    const mode = (...t: FulfillmentTypeEnum[]) => service.resolveFulfillmentMode(new Set(t));
    it('ships anything with a physical item', () => {
      expect(mode(FulfillmentTypeEnum.PHYSICAL)).toBe('delivery');
      expect(mode(FulfillmentTypeEnum.SERVICE, FulfillmentTypeEnum.PHYSICAL)).toBe('delivery');
    });
    it('treats service and digital orders as not shipped', () => {
      expect(mode(FulfillmentTypeEnum.SERVICE)).toBe('appointment');
      expect(mode(FulfillmentTypeEnum.DIGITAL)).toBe('digital');
    });
  });

  describe('shipping fee', () => {
    const env = { ...process.env };
    afterEach(() => (process.env = { ...env }));
    it('uses the configured NGN rates', () => {
      process.env.SHIPPING_BASE_FEE = '2000';
      process.env.SHIPPING_FEE_PER_5KG = '700';
      expect(service.calculateShipping(1, 1)).toBe(2000);
      expect(service.calculateShipping(12, 1)).toBe(2000 + 2 * 700);
    });
    it('falls back to defaults on bad config', () => {
      process.env.SHIPPING_BASE_FEE = 'abc';
      delete process.env.SHIPPING_FEE_PER_5KG;
      expect(service.calculateShipping(0.5, 1)).toBe(1500);
    });
  });

  describe('cart reservation check', () => {
    const held = { status: 'held', expires_at: new Date(Date.now() + 60_000) };
    it('requires a reservation for items saved before item_type existed', () => {
      expect(() =>
        service.validateCartReservations([{ variant_id: 1, item_type: null, inventory_reservation: null }]),
      ).toThrow(/no inventory reservation/);
    });
    it('accepts a held reservation', () => {
      expect(() =>
        service.validateCartReservations([{ variant_id: 1, item_type: null, inventory_reservation: held }]),
      ).not.toThrow();
    });
  });
});

describe('AddressService.getCustomerSnapshotOrThrow', () => {
  const address = {
    id: 7,
    addressable_type: AddressableTypeEnum.CUSTOMER,
    addressable_id: 3,
    contact_name: 'Ada',
    address_line1: '1 Road',
  };
  const make = (found: any) =>
    new AddressService({ findById: jest.fn().mockResolvedValue(found) } as any, {} as any);

  it("returns the customer's own address", async () => {
    await expect(make(address).getCustomerSnapshotOrThrow(7, 3)).resolves.toMatchObject({ name: 'Ada' });
  });
  it("hides another customer's address", async () => {
    await expect(make(address).getCustomerSnapshotOrThrow(7, 4)).rejects.toBeInstanceOf(NotFoundException);
  });
  it('hides store addresses', async () => {
    const store = { ...address, addressable_type: AddressableTypeEnum.STORE };
    await expect(make(store).getCustomerSnapshotOrThrow(7, 3)).rejects.toBeInstanceOf(NotFoundException);
  });
});
