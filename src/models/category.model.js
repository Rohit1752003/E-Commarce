import mongoose from "mongoose";

const categorySchema = new mongoose.Schema(
    {
        name: {
            type: String,
            required: true,
            unique: true,
            trim: true,
        },
        isActive: {
            type: Boolean,
            default: true,
        },
    },
    {
        timestamps: true,
        toJSON: { virtuals: true },
        toObject: { virtuals: true },
    }
);

// Define virtuals AFTER initializing the schema
categorySchema.virtual("products", {
    ref: "Product",
    localField: "_id",
    foreignField: "category",
});

const Category = mongoose.model("Category", categorySchema);

export default Category;
