import mongoose, { ClientSession } from "mongoose";
import { RoleModel, UserModel } from "../models/user.model.js";
import { TUser } from "../types/user.type.js";

export class UserRepository {
  async findRole(name: string): Promise<{ name: string; _id: string } | null> {
    return await RoleModel.findOne({ name });
  }
  async findRoleById(
    id: string,
  ): Promise<{ name: string; _id: string } | null> {
    return await RoleModel.findOne({ _id: id });
  }
  async findAll(): Promise<TUser[]> {
    return await UserModel.find();
  }
  async findById(id: string): Promise<TUser | null> {
    const user = await UserModel.aggregate([
      {
        $match: { _id: new mongoose.Types.ObjectId(id) },
      },
      {
        $lookup: {
          from: "userprofiles", // collection name is plural by default
          localField: "_id",
          foreignField: "userId",
          as: "userprofile",
        },
      },
      {
        $unwind: {
          path: "$userprofile",
          preserveNullAndEmptyArrays: true, // if user doesn't have profile
        },
      },
      {
        $addFields: {
          id: "$_id",
        },
      },
      {
        $project: {
          _id: 0,
          id: 1,
          email: 1,
          onboarding: 1,
          createdAt: 1,
          updatedAt: 1,
          roleId: 1,
          userProfile: {
            profilePicture: "$userprofile.profilePicture",
            firstName: "$userprofile.firstName",
            lastName: "$userprofile.lastName",
            phone: "$userprofile.phone",
            jobTitle: "$userprofile.jobTitle",
            timeZone: "$userprofile.timeZone",
            address: "$userprofile.address",
          },
        },
      },
      // {
      //   $lookup: {
      //     from: "usersubscriptions",
      //     localField: "_id",
      //     foreignField: "userId",
      //     as: "usersubscription",
      //   },
      // },
      // {
      //   $unwind: {
      //     path: "$usersubscription",
      //     preserveNullAndEmptyArrays: true,
      //   },
      // },
      // {
      // $project: {
      //   _id: 1,
      //   email: 1,
      //   onboarding: 1,
      //   createdAt: 1,
      //   updatedAt: 1,
      //   roleId: 1,
      //   userprofile: 1,
      // }
      // },
    ]);

    // Return single object if found
    return user[0] ? user[0] : null;
    // return await UserModel.findOne({ _id: id });
  }
  async findByEmail(email: string): Promise<TUser | null> {
    // Exact match first (existing accounts keep whatever case they signed up with),
    // then the lowercase form (new accounts are stored lowercase). Both use the
    // unique email index. Never log the document: it contains the password hash.
    const exact = email.trim();
    let user = await UserModel.findOne({ email: exact });
    const lower = exact.toLowerCase();
    if (!user && lower !== exact) {
      user = await UserModel.findOne({ email: lower });
    }
    return user ? (user.toJSON() as unknown as TUser) : null;
  }
  async findByGoogleId(googleId: string): Promise<TUser | null> {
    const user = await UserModel.findOne({ googleId });
    return user ? (user.toJSON() as unknown as TUser) : null;
  }
  async create(data: Partial<TUser>, session?: ClientSession): Promise<TUser> {
    // const role = await RoleModel.findOne({ name: "ADMIN" });
    const user = await UserModel.create([{ ...data }], { session });
    return user[0].toJSON() as unknown as TUser;
  }
  async update(
    id: string,
    data: Partial<TUser>,
    session?: ClientSession,
  ): Promise<TUser | null> {
    return await UserModel.findByIdAndUpdate(id, data, { new: true, session });
  }
  async delete(id: string): Promise<boolean> {
    const result = await UserModel.findByIdAndDelete(id);
    return !!result;
  }

  async deleteMany(userIds: string[], session?: ClientSession): Promise<void> {
    await UserModel.deleteMany({
      _id: { $in: userIds },
    }).session(session || null);
  }
}
