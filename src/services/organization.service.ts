import crypto from "crypto";
import { generateSlug } from "../utils/typography.js";
import { HttpError } from "../utils/http.error.js";
import { ClientSession } from "mongoose";
import {
  CreateOrganizationDto,
  CreateOrganizationResponseDto,
  OrganizationResponseDto,
} from "../dtos/organization.dto.js";
import { OrganizationRepository } from "../repositories/organization.repository.js";
import { TOrganizationMember } from "../types/organization.type.js";
import { TeamRepository } from "../repositories/team.repository.js";
import { ActivityLogService } from "./activityLog.service.js";

export class OrganizationService {
  private activityLogService = new ActivityLogService();
  constructor(
    private organizationRepository: OrganizationRepository,
    private teamRepository: TeamRepository,
  ) {}

  //============ ORGANIZATION SERVICE =============

  // ORGANIZATION CREATE SERVICE
  async create(
    data: CreateOrganizationDto,
    session: ClientSession,
  ): Promise<CreateOrganizationResponseDto | null> {
    const organization = await this.organizationRepository.create(
      data,
      session,
    );

    return organization ? organization : null;
  }
  async update(
    orgId:string,
    data: CreateOrganizationDto,
    session?: ClientSession,
  ): Promise<OrganizationResponseDto | null> {
    const previous = await this.organizationRepository.findById(orgId);
    const organization = await this.organizationRepository.update(
      orgId,
      data,
      session,
    );

    console.log("Org Data",organization)

    await this.activityLogService.logUpdate({
      oldDoc: previous,
      newDoc: organization,
      organizationId: orgId,
      entityType: "organization",
      entityId: orgId,
      actor: { type: "user", name: "" },
      metadata: { name: (organization as any)?.name },
    });

    return organization ? organization : null;
  }
  // ORGANIZATION DETAILS GET BY ORGANIZATION ID SERVICE
  async getOrganizationDetailsByOrganizationId(
    id: string,
  ): Promise<{ doc: OrganizationResponseDto }> {
    const organization = await this.organizationRepository.findById(id);

    if (!organization) throw HttpError.notFound("Organization not found");

    return {
      doc: new OrganizationResponseDto(organization),
    };
  }

  // CHECK IF ORGANIZATION EXISTS
  async isOrganizationExists(id: string, session?: ClientSession): Promise<boolean> {
    return Boolean(await this.organizationRepository.findByCreatedById(id, session));
  }

  /** "Aarohi Retail" → "aarohi-retail", or "aarohi-retail-x7k2" when taken (slugs are unique). */
  async generateUniqueSlug(name: string): Promise<string> {
    const base = (generateSlug(name) || "workspace").slice(0, 60).replace(/-+$/, "") || "workspace";
    if (!(await this.organizationRepository.slugExists(base))) return base;
    for (let attempt = 0; attempt < 5; attempt++) {
      const candidate = `${base}-${crypto.randomBytes(3).toString("hex").slice(0, 4)}`;
      if (!(await this.organizationRepository.slugExists(candidate))) return candidate;
    }
    return `${base}-${crypto.randomBytes(6).toString("hex")}`;
  }

  //============ ORGANIZATION MEMBERS SERVICE =============
  //CREATE ORGANIZATION MEMBERS (USERS)
  async createOrganizationMember(
    data: Partial<TOrganizationMember>,
    session: ClientSession,
  ) {
    return await this.teamRepository.createOrganizationMember(data, session);
  }

  // GET ORGANIZATION MEMBERS BY USER ID
  async getOrganizationMembersByUserId(id: string) {
    return await this.teamRepository.getOrganizationMembersByUserId(id);
  }
}
