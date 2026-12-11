import { HttpError } from "../utils/http.error.js";
import { ClientSession } from "mongoose";

import { ConfigurationItemDto } from "../dtos/configuration.dto.js";
import { ConfigRepository } from "../repositories/config.repository.js";
import { DEFAULT_CONFIGS } from "../constants/defaultConfigs.constant.js";

export class ConfigBootstrapService {
  constructor(private configRepository: ConfigRepository) {}

  async seedDefaultConfigs({
    organizationId,
    userId,
    session,
  }: {
    organizationId: string;
    userId: string;
    session: ClientSession;
  }) {
    const configs = DEFAULT_CONFIGS.map((config) => ({
      ...config,
      organizationId,
      createdBy: userId,
    }));

    await this.configRepository.insertMany(configs as any, session);
  }

  async getConfigurations({
    organizationId,
    module,
    configType,
  }: {
    organizationId: string;
    module?: string;
    configType?: string;
  }) {
    const configs = await this.configRepository.findConfigurations({
      organizationId,
      module,
      configType,
    });

    return {
      doc: configs,
    };
  }

  /** The configuration, only when it belongs to the user's organisation (404 otherwise). */
  private async ownConfig(organizationId: string, configId: string) {
    const config = await this.configRepository.findById(configId);
    if (!config || String((config as { organizationId?: unknown }).organizationId) !== String(organizationId)) {
      throw HttpError.notFound("Configuration not found");
    }
    return config;
  }

  async createConfigItem(organizationId: string, configId: string, dto: ConfigurationItemDto) {
    const config = await this.ownConfig(organizationId, configId);
    if (config.values.length >= 50) throw HttpError.badRequest("You can have up to 50 statuses here");

    const label = dto.label.toLowerCase();
    if (config.values.some((item) => item.label.toLowerCase() === label)) {
      throw HttpError.conflict("A status with this name already exists");
    }
    // The key is made from the name on the server (the client can't choose or reuse one).
    const key = await this.generateKey(dto.label);
    if (!key) throw HttpError.badRequest("Use letters or numbers in the status name");
    if (config.values.some((item) => item.key === key)) {
      throw HttpError.conflict("A status with a very similar name already exists");
    }

    const order = dto.order ?? Math.max(0, ...config.values.map((item) => Number(item.order) || 0)) + 1;
    return this.configRepository.addItem(configId, { label: dto.label, color: dto.color, order, key });
  }

  async updateConfigItem(organizationId: string, configId: string, itemId: string, dto: ConfigurationItemDto) {
    const config = await this.ownConfig(organizationId, configId);
    const item = config.values.find((value) => value._id?.toString() === itemId);
    if (!item) throw HttpError.notFound("Status not found");
    if (item.editable === false) throw HttpError.forbidden("This status can't be changed");

    const label = dto.label.toLowerCase();
    if (config.values.some((value) => value._id?.toString() !== itemId && value.label.toLowerCase() === label)) {
      throw HttpError.conflict("A status with this name already exists");
    }

    // Was returned without `await`: the response carried an empty object.
    const updated = await this.configRepository.updateItem(configId, itemId, { label: dto.label, ...(dto.color ? { color: dto.color } : {}) });
    return { doc: updated };
  }

  async deleteConfigItem(organizationId: string, configId: string, itemId: string) {
    const config = await this.ownConfig(organizationId, configId);
    const item = config.values.find((value) => value._id?.toString() === itemId);
    if (!item) throw HttpError.notFound("Status not found");
    // The page said system statuses can't be deleted, but the API allowed it.
    if (item.system || item.deletable === false) throw HttpError.forbidden("System statuses can't be deleted");
    return this.configRepository.removeItem(configId, itemId);
  }

  async reorderConfigItems(organizationId: string, configId: string, items: { id: string; order: number }[]) {
    const config = await this.ownConfig(organizationId, configId);
    const ids = new Set(config.values.map((value) => value._id?.toString()));
    if (items.length !== ids.size || items.some((item) => !ids.has(item.id))) {
      throw HttpError.badRequest("The list changed. Refresh and try again.", undefined, "CONFIG_ORDER_STALE");
    }
    return this.configRepository.reorderItems(configId, items);
  }

  async generateKey(value: string) {
    return value
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, "")
      .replace(/\s+/g, "_");
  }
}
