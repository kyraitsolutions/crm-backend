import { ClientSession } from "mongoose";
import { Organization } from "../models/organization.model.js";
import { TOrganization } from "../types/organization.type.js";

/** Clients send `companySize`; the schema field is `size` (unknown keys are dropped by Mongoose). */
function withStoredSize<T extends Record<string, unknown>>(data: T): T {
  const { companySize, ...rest } = data as T & { companySize?: unknown };
  if (companySize === undefined) return data;
  return { ...rest, size: companySize } as unknown as T;
}

export class OrganizationRepository {
  // ORGANIZATIONS
  async create(
    data: Partial<TOrganization>,
    session: ClientSession,
  ): Promise<TOrganization> {
    const organization = await Organization.create([withStoredSize(data)], { session });
    return organization[0].toJSON() as unknown as TOrganization;
  }

  async update(
    orgId: string,
    data: Partial<TOrganization>,
    session?: ClientSession,
  ): Promise<TOrganization | null> {
    const updated = await Organization.findOneAndUpdate(
      { _id: orgId },
      { $set: withStoredSize(data) },
      { new: true, session },
    ).lean();
    return updated as unknown as TOrganization | null;
  }
  async findAll(): Promise<any> {
    return await Organization.find({});
  }
  async findById(id: string): Promise<TOrganization | null> {
    return Organization.findById(id);
  }
  async findByCreatedById(id: string, session?: ClientSession): Promise<{ _id: unknown } | null> {
    return Organization.findOne({ createdBy: id }, { _id: 1 }).session(session ?? null).lean();
  }

  async slugExists(slug: string, session?: ClientSession): Promise<boolean> {
    return Boolean(await Organization.exists({ slug }).session(session ?? null));
  }
}
