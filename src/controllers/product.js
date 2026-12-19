import Product from "../models/product.model.js";
import Category from "../models/category.model.js";
import AppError from "../utils/apiError.js";
import ApiResponse from "../utils/apiResponce.js";
import {isAdmin} from "../middleware/isAdmin.js";
import { deleteOnCloudinary, uploadOnCloudinary } from "../utils/cloudinary.js";
import { response } from "express";
import { getIO } from "../socket/socket.js";
import cart from "../routes/cart.route.js";
import mongoose from "mongoose";
import redisClient from "../config/redis.js";
import crypto from "crypto";
import { json, number } from "zod";
import cartSchema from "../validators/cart.validators.js";

const createProduct = async (req , res)=>{

        const {name ,description , price ,stock  , category } = req.body;

        const product  = await Product.findOne({name});

        if(product)throw new AppError(409 , "Product Already Exist")

        const categoryExist = await Category.findById(category);
        
        if (!categoryExist || categoryExist.isActive !==true) {
            throw new AppError(404, "Category Does not Exist");
        }

        const imgesUrls  = req.files || []

       if (imgesUrls.length === 0) {
    throw new AppError(400, "At least one image is required");
}
        let uploadResposes = []
        if(imgesUrls){
            try{
                 for(const img of imgesUrls ){
                 const responce = await uploadOnCloudinary(img.path)
                 uploadResposes.push(responce)

            }
            }catch(err){
                    for(const id of uploadResposes)
                    await deleteOnCloudinary(id.public_id)
                throw new AppError(500 , "upload Failed")
            }
           
        }
        if(uploadResposes){
            try{
              const images = uploadResposes.map((image) => ({
                url: image.secure_url,
                publicId: image.public_id
            }));
            const product = await Product.create({
            name , description , price , stock , category , images
        })
        const io = getIO();
        io.to("admins").emit('admin' , {
            message : `New Product Added to System ${product.name} and its Category is ${product.category}`
        })
        try{
            if(redisClient?.isOpen){
                await redisClient.incr("categories:version");
                await redisClient.incr("products:version");
            }
        }catch(err){
            console.error("Redis error:", err.message); 
        }
        res.status(201).json(new ApiResponse(201 ,"Product Created Succesfully" , product ))
            }catch(err){
                 for(const id of uploadResposes)
                    await deleteOnCloudinary(id.public_id)
                  throw err
            }
           
        }
       
}
const getAllProduct = async (req, res) => {
    const { sort, search, category, page = 1, limit = 10 } = req.query;

    const pageNum = Number(page);
    const limitNum = Number(limit);

    // Validate pagination
    if (
        !Number.isInteger(pageNum) ||
        !Number.isInteger(limitNum) ||
        pageNum < 1 ||
        limitNum < 1
    ) {
        throw new AppError(400, "Invalid pagination values");
    }

    // Normalize query parameters
    const normalizedCategory = category?.trim().toLowerCase();
    const normalizedSearch = search?.trim();

    const filter = {
        isActive: true,
        stock: { $gt: 0 }
    };

    const defaultSort = sort || "-createdAt";

    // Query used for cache-key generation
    const query = {
        category: normalizedCategory || "all",
        sort: defaultSort,
        limit: limitNum,
        page: pageNum,
        search: normalizedSearch || "none"
    };

    const hashedKey = crypto
        .createHash("sha256")
        .update(JSON.stringify(query))
        .digest("hex");

    const versionKey = "products:version";

    let version;
    let cacheAvailable = false;

    // Get listing cache version
    try {
        if (redisClient?.isOpen) {
            await redisClient.set(versionKey, "1", { NX: true });

            const currentVersion = await redisClient.get(versionKey);
            const parsedVersion = Number(currentVersion);

            if (
                currentVersion !== null &&
                Number.isSafeInteger(parsedVersion) &&
                parsedVersion >= 1
            ) {
                version = parsedVersion;
                cacheAvailable = true;
            }
        }
    } catch (err) {
        console.error("Redis version error:", err.message);
    }

    const cacheKey = cacheAvailable
        ? `products:v${version}:${hashedKey}`
        : null;

    // Check Redis cache
    try {
        if (cacheAvailable && redisClient?.isOpen) {
            const cacheData = await redisClient.get(cacheKey);

            if (cacheData) {
                return res.status(200).json(
                    new ApiResponse(
                        200,
                        "All products fetched successfully",
                        JSON.parse(cacheData)
                    )
                );
            }
        }
    } catch (err) {
        console.error("Cache read error:", err.message);
    }

    // Category filtering
    if (normalizedCategory) {
        if (mongoose.isObjectIdOrHexString(normalizedCategory)) {
            filter.category = normalizedCategory;
        } else {
            const categoryDoc = await Category.findOne({
                name: {
                    $regex: `^${normalizedCategory}$`,
                    $options: "i"
                }
            });

            if (!categoryDoc) {
                return res.status(404).json(
                    new ApiResponse(404, "Category Does not Exist", [])
                );
            }

            filter.category = categoryDoc._id;
        }
    }

    // Search filtering
    if (normalizedSearch) {
        filter.$or = [
            {
                name: {
                    $regex: normalizedSearch,
                    $options: "i"
                }
            },
            {
                description: {
                    $regex: normalizedSearch,
                    $options: "i"
                }
            }
        ];
    }

    // Sorting
    const sortDirection = defaultSort.startsWith("-") ? -1 : 1;

    const sortField = defaultSort.startsWith("-")
        ? defaultSort.substring(1)
        : defaultSort;

    const sortOption = {
        [sortField]: sortDirection
    };

    // Pagination
    const skip = (pageNum - 1) * limitNum;

    const totalProduct = await Product.countDocuments(filter);
    const totalPages = Math.ceil(totalProduct / limitNum);

    const product = await Product.find(filter)
        .sort(sortOption)
        .populate("category", "name")
        .skip(skip)
        .limit(limitNum);

    const response = {
        product,
        pagination: {
            totalProduct,
            page: pageNum,
            limit: limitNum,
            totalPages,
            hasNextPage: pageNum < totalPages,
            hasPreviousPage: pageNum > 1
        }
    };

    // Store response in Redis
    const ttl = 200;

    try {
        if (cacheAvailable && redisClient?.isOpen) {
            await redisClient.set(
                cacheKey,
                JSON.stringify(response),
                { EX: ttl }
            );
        }
    } catch (err) {
        console.error("Cache write error:", err.message);
    }

    return res.status(200).json(
        new ApiResponse(
            200,
            "Product Fetched Successfully",
            response
        )
    );
};

const adminAllProduct =async(req , res)=>{

    const { sort, search, stock , isActive , category, page = 1, limit = 10 } = req.query;

    // Convert page & limit to numbers
    const pageNum = Number(page);
    const limitNum = Number(limit);

    const filter = {};

    // 1. Add category filtering (case-insensitive)
   // 1. Add category filtering (case-insensitive)
    if (category) {
        if(mongoose.isObjectIdOrHexString(category)){
            filter.category = category;
        }
        else {
            const categoryDoc = await Category.findOne({ name: { $regex: `^${category}$`, $options: 'i' } });
            if (categoryDoc) {
                filter.category = categoryDoc._id;
            }
            if(!categoryDoc){
                return res.status(404).json(new ApiResponse(404, "Category Does not Exist", []));
            }
        }
        
      
    }

    // 2. Fix $or array (each field needs its own separate object)
    if (search) {
        filter.$or = [
            { name: { $regex: search, $options: 'i' } },
            { description: { $regex: search, $options: 'i' } },
            { stock: { $regex: search, $options: 'i' } },
            { isActive: { $regex: search, $options: 'i' } }
        ];
    }

    // Sorting
    const sortValue = sort || '-createdAt';
    const sortDirection = sortValue.startsWith('-') ? -1 : 1;
    const sortField = sortValue.startsWith('-') ? sortValue.substring(1) : sortValue;
    const sortOption = { [sortField]: sortDirection };

    // Pagination
    const skip = (pageNum - 1) * limitNum;
    const totalProduct = await Product.countDocuments(filter);
    const totalPages = Math.ceil(totalProduct / limitNum);

    const product = await Product.find(filter)
        .sort(sortOption).populate('category' , 'name')
        .skip(skip)
        .limit(limitNum);

    res.status(200).json(
        new ApiResponse(200, "Product Fetched Successfully", {
            product,
            pagination: {
                totalProduct,
                page: pageNum,
                limit: limitNum,
                totalPages,
                hasNextPage: pageNum < totalPages,
                hasPreviousPage: pageNum > 1,
            }
        })
    );

}

const getOneProduct  = async (req , res)=>{
    const {id} = req.params;
    if(!mongoose.isObjectIdOrHexString(id)){
       throw new AppError(400 , "Invalid Product Id")
    }
    const cacheKey = `product:${id}`;
    const ttl = 600

    try{
        if(redisClient?.isOpen){
            const cachedProduct = await redisClient.get(cacheKey);
            if(cachedProduct){
                const product = JSON.parse(cachedProduct);
                console.log("Product fetched from Redis cache");
                return res.status(200).json(new ApiResponse(200 , "Product Fetch Succesfully" , product))
            }
        }
    }catch(err){
        console.error("Redis error:", err.message);
    }

    const product = await Product.findOne({
        _id: id,
        stock : {$gt:0},
        isActive : true
    }).populate('category');
    if(!product)throw new AppError(404 , "Product Does not Exist")

    try{
        if(redisClient?.isOpen){
            await redisClient.set(cacheKey , JSON.stringify(product) , {
                EX : ttl
            })
        }
    }catch(err){
        console.error("Redis error:", err.message);
    }
    res.status(200).json(new ApiResponse(200 , "Product Fetch Succesfully" , product))
}


const updateProduct = async (req, res) => {
    const { id } = req.params;

    if (!mongoose.isObjectIdOrHexString(id)) {
        throw new AppError(400, "Invalid Product Id");
    }

    const product = await Product.findById(id);

    if (!product) {
        throw new AppError(404, "Product Does not Exist");
    }

    const {
        name,
        price,
        stock,
        category,
        description,
        isActive
    } = req.body;

    const updateData = {};

    if (name !== undefined) updateData.name = name;
    if (description !== undefined) updateData.description = description;
    if (price !== undefined) updateData.price = price;
    if (stock !== undefined) updateData.stock = stock;
    if (isActive !== undefined) updateData.isActive = isActive;

    if (category !== undefined) {
        const existCategory = await Category.findOne({
            _id: category,
            isActive: true
        });

        if (!existCategory) {
            throw new AppError(
                404,
                "Category Does not Exist or is Inactive"
            );
        }

        updateData.category = category;
    }

    // Reject empty updates
    if (Object.keys(updateData).length === 0) {
        throw new AppError(400, "Provide at least one field to update");
    }

    const updatedProduct = await Product.findByIdAndUpdate(
        id,
        updateData,
        {
            new: true,
            runValidators: true
        }
    ).populate("category");

    if (!updatedProduct) {
        throw new AppError(404, "Product Does not Exist");
    }

    // Invalidate caches
    const cacheKey = `product:${id}`;

    try {
        if (redisClient?.isOpen) {
            await redisClient.incr("categories:version");
            await redisClient.incr("products:version");
            await redisClient.del(`category:${product.category}`);
            await redisClient.del(cacheKey);
        }
    } catch (err) {
        console.error("Redis error:", err.message);
    }

    return res.status(200).json(
        new ApiResponse(
            200,
            "Product Updated Successfully",
            updatedProduct
        )
    );
};

const deleteProduct = async (req, res) => {
    const { id } = req.params;

    if (!mongoose.isObjectIdOrHexString(id)) {
        throw new AppError(400, "Invalid Product ID");
    }

    const { wantToChangeIsActive, wantToChangeStock } = req.body;

    const product = await Product.findById(id);

    if (!product) {
        throw new AppError(404, "Product Does not Exist");
    }

    const updateData = {};

    if (wantToChangeIsActive !== undefined) {
        updateData.isActive = wantToChangeIsActive;
    }

    if (wantToChangeStock !== undefined) {
        updateData.stock = wantToChangeStock;
    }

    // Reject empty updates
    if (Object.keys(updateData).length === 0) {
        throw new AppError(400, "Provide at least one field to update");
    }

    const updatedProduct = await Product.findOneAndUpdate(
        {
            _id: id,
            $or: [
                { isActive: true },
                { stock: { $gt: 0 } }
            ]
        },
        {
            $set: updateData
        },
        {
            new: true,
            runValidators: true
        }
    );

    if (!updatedProduct) {
        throw new AppError(
            404,
            "Product Does not Exist or is already deactivated"
        );
    }

    // Invalidate caches
    const cacheKey = `product:${id}`;

    try {
        if (redisClient?.isOpen) {
            await redisClient.incr("categories:version");
            await redisClient.del(`category:${product.category}`);
            await redisClient.incr("products:version");
            await redisClient.del(cacheKey);
        }
    } catch (err) {
        console.error("Redis error:", err.message);
    }

    return res.status(200).json(
        new ApiResponse(
            200,
            "Product Deactivated Successfully",
            updatedProduct
        )
    );
};
const upadteProductImg = async (req, res) => {
    const imgesUrls = req.files;
    const { id } = req.params;

    if (!mongoose.isObjectIdOrHexString(id)) {
        throw new AppError(400, "Invalid Product Id");
    }

    const find = await Product.findById(id);

    if (!find) {
        throw new AppError(404, "Product Does not Exist");
    }

    if (!imgesUrls || imgesUrls.length === 0) {
        throw new AppError(400, "Please Provide at Least one Img");
    }

    let uploadResposes = [];

    // Upload images
    try {
        for (const img of imgesUrls) {
            const response = await uploadOnCloudinary(img.path);
            uploadResposes.push(response);
        }
    } catch (err) {
        for (const image of uploadResposes) {
            await deleteOnCloudinary(image.public_id);
        }

        throw new AppError(500, "Upload Failed");
    }

    const images = [
        ...find.images,
        ...uploadResposes.map((image) => ({
            url: image.secure_url,
            publicId: image.public_id
        }))
    ];

    // Update MongoDB
    let updateImg;

    try {
        updateImg = await Product.findByIdAndUpdate(
            id,
            { images },
            {
                new: true,
                runValidators: true
            }
        ).populate("category");

        if (!updateImg) {
            throw new AppError(404, "Product Does not Exist");
        }
    } catch (err) {
        for (const image of uploadResposes) {
            await deleteOnCloudinary(image.public_id);
        }

        if (err instanceof AppError) {
            throw err;
        }

        throw new AppError(500, "Cannot update product images");
    }

    // Invalidate Redis separately
    try {
        if (redisClient?.isOpen) {
            await redisClient.incr("categories:version");
            await redisClient.incr("products:version");
            await redisClient.del(`category:${updateImg.category}`);
            await redisClient.del(`product:${id}`);
        }
    } catch (err) {
        console.error("Redis error:", err.message);
    }

    return res.status(201).json(
        new ApiResponse(
            201,
            "Product Images Updated Successfully",
            updateImg
        )
    );
};
const removeImgOnUpdate = async (req, res) => {
    const { id } = req.params;
    const { publicId: publicIds = [] } = req.body;

    const product = await Product.findById(id);

    if (!product) {
        throw new AppError(404, "Product Does not Exist");
    }

    if (!Array.isArray(publicIds) || publicIds.length === 0) {
        throw new AppError(400, "Please provide image publicId");
    }

    // Check that every requested image belongs to this product
    for (const publicId of publicIds) {
        const imageExists = product.images.some(
            (image) => image.publicId === publicId
        );

        if (!imageExists) {
            throw new AppError(
                400,
                `Image ${publicId} does not belong to this product`
            );
        }
    }

    try {
        // Delete from Cloudinary
        for (const publicId of publicIds) {
         await deleteOnCloudinary(publicId);
           
            
        }
    }
        catch(err){
            throw new AppError(500 , "Imges Cannot be Deleted / Imeges Deletion Failed")
        }
        try{

        // Remove images from MongoDB
        product.images = product.images.filter(
            (image) => !publicIds.includes(image.publicId)
        );

        await product.save();

         const cacheKey = `product:${id}`;
        try{
        if(redisClient?.isOpen){
            await redisClient.incr("products:version");
            await redisClient.incr("categories:version");
            await redisClient.del(`category:${product.category}`);
                    await redisClient.del(cacheKey);
                }
        }  catch(err){
            console.error("Redis error:", err.message);
       }

        return res.status(200).json(
            new ApiResponse(
                200,
                "Images deleted successfully",
                product
            )
        );

    } catch (err) {
        
        throw new AppError(500, "Failed to delete photos");
    }

};
export {createProduct  , getAllProduct ,adminAllProduct, getOneProduct,deleteProduct , updateProduct  ,upadteProductImg  , removeImgOnUpdate }