import Category from '../models/category.model.js'
import AppError from '../utils/apiError.js';
import ApiResponse from '../utils/apiResponce.js';
import Product from '../models/product.model.js';
import redisClient from '../config/redis.js';
import crypto from 'crypto';
const createCategory = async(req , res)=>{
        const {name} = req.body

        const exist = await Category.findOne({name});
        if(exist)throw new AppError(409 , "Category Already Exist")
        const category = await Category.create({name})
    const versionKey = `categories:version`;
    try{
        if(redisClient?.isOpen){
            await redisClient.incr(versionKey);
            console.log('Redis version incremented for categories');
        }
    }catch(err){
        console.error('Error incrementing Redis version for categories:', err);
    }
        res.status(201).json(new ApiResponse(201 , "Category Created Succesfuuly", category));
}
const getAllCategory = async(req , res)=>{
    const {search  , page , limit , sort} = req.validatedQuery    
    const filter = {};
    const escapeRegex = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Inside filter:


    const normalizedSearch = search?.trim();
    if(search){
        filter.$or = [
            {
                name:{
                $regex: escapeRegex(normalizedSearch),
                    $options: 'i',
                }  
            }
        ]
    }
    const defaultSort = sort || 'createdAt';
    const pageNum = parseInt(page) || 1;
    const limitNum = parseInt(limit) || 10; 
       
    const normalizeQuery = {
        search : normalizedSearch || null,
        page : pageNum,
        limit : limitNum,
        sort : defaultSort
        
    }
    const hashedQuery = crypto.createHash('sha256').update(JSON.stringify(normalizeQuery)).digest('hex');
    let version ;
    let availableToCache = false;
    const versionKey = `categories:version`;
    try {
        if (redisClient?.isOpen ) {
            await redisClient.set(versionKey, "1", { NX: true });

            const currentVersion = await redisClient.get(versionKey);
            const parsedVersion = Number(currentVersion);

            if (
                currentVersion !== null &&
                Number.isSafeInteger(parsedVersion) &&
                parsedVersion >= 1
            ) {
                version = parsedVersion;
                availableToCache = true;
            }
        }
    } catch (err) {
        console.error("Redis version error:", err.message);
    }

    const cacheKey = `categories:v${version}:${hashedQuery}`;

    try{
        if(redisClient?.isOpen && availableToCache === true){
            const cachedData = await redisClient.get(cacheKey);
            if(cachedData){
                return res.status(200).json(
                    new ApiResponse(
                        200,
                        "All categories fetched from cache",
                        JSON.parse(cachedData)
                    )
                );
            }
        }
    } catch (err) {
        console.error("Redis cache error:", err.message);
    }

    const sortValue = sort || 'createdAt';
    const sortDirection = sortValue.startsWith('-') ?-1 :1;
    const sortField =  sortValue.startsWith('-')?sortValue.substring(1):sortValue
    const sortOption = {
        [sortField]:sortDirection
    }
    const totalCategory = await Category.countDocuments(filter);
    // ✅ Fixed
const skip = (pageNum - 1) * limitNum;
const getAll = await Category.find(filter).sort(sortOption).skip(skip).limit(limitNum);
const totalPages = Math.ceil(totalCategory / limitNum);

const responseData = {
    getAll,
    pagination: {
        totalCategory,
        page: pageNum,
        limit: limitNum,
        totalPages,
        hasNextPage: pageNum < totalPages,
        hasPreviousPage: pageNum > 1,
    },
};

    try{
        if(redisClient?.isOpen && availableToCache === true){
            await redisClient.set(cacheKey, JSON.stringify(responseData), {
                EX: 3600, // Set an expiration time (in seconds) for the cached data
              });
            console.log('Redis client is caching categories');
        }
    }catch(err){
        console.error('Error caching categories in Redis:', err);
    }
    res.status(200).json(new ApiResponse(200 , "All category Fetched" , responseData))

    
}
const getAllProductsByCategory = async(req , res)=>{
    const {id} = req.params;
    const category = await Category.findById(id)
    
    if(!category)throw new AppError(404 , "Category Does not Exist");

    const products = await Product.find({category : id})

    if(!products || products.length === 0)throw new AppError(404 , "No Products Found for this Category");

    res.status(200).json(new ApiResponse(200 , "All Products Fetched for this Category" , products));




}
const getOneCategory = async (req , res)=>{
    const {id} = req.params;
     const cacheKey = `category:${id}`;
    try{
        if(redisClient?.isOpen){
           
           
               console.log('Redis client is retrieve');
          const cachedCategory = await redisClient.get(cacheKey);

if (cachedCategory) {
    return res.status(200).json(
        new ApiResponse(
            200,
            "Single Category Fetched Successfully",
            JSON.parse(cachedCategory)
        )
    );
}
          

        }
    }catch(err){
        console.error('Error fetching category from Redis:', err);
    }

    const category = await Category.findById(id).populate('products' ,"name");
    if(!category)throw new AppError(404 , "Category Does  not Exist");
   
    try{
        if(redisClient?.isOpen){
            await redisClient.set(cacheKey, JSON.stringify(category), {
                EX: 3600, // Set an expiration time (in seconds) for the cached data
              });
            console.log('Redis client is caching category');
        }
    }catch(err){
        console.error('Error caching category in Redis:', err);
    }
    
    res.status(200).json(new ApiResponse(200 , "Single Category Fetched succesfully" , category));

}
const updateCategory = async(req , res)=>{
    const {id} = req.params;
    const {name , isActive} = req.body
    const category = await Category.findById(id);
       if(!category)throw new AppError(404 , "Category Does  not Exist");
       const updateData = {};

if (name !== undefined) {
    updateData.name = name;
}

if (isActive !== undefined) {
    updateData.isActive = isActive;
}
    const updateCat = await Category.findByIdAndUpdate(
        id ,updateData , {
         new: true,
      runValidators: true })
      if(!updateCat) {
        throw new AppError(404, "Category not found");
      }
const versionKey = `categories:version`;
      const cacheKey = `category:${id}`;
       try{
        if(redisClient?.isOpen){
            
             await redisClient.incr(versionKey);
          await redisClient.del(cacheKey);
                     console.log('Redis key is deleted');

        }
    }catch(err){
        console.error('Error fetching category from Redis:', err);
    }
    res
      .status(200)
      .json(new ApiResponse(200, 'category Updated Successfully', updateCat));
}
const deactivateCategory = async (req, res)=>{
    const {id}= req.params ;
    const category = await Category.findById(id);
    if(!category)throw new AppError(404 , "Category Does  not Exist");
   
    category.isActive = false;
    await category.save()
    const versionKey = `categories:version`;
    
          
       
     const cacheKey = `category:${id}`;
       try{
        if(redisClient?.isOpen){
            
             await redisClient.incr(versionKey);
          await redisClient.del(cacheKey);
             console.log('Redis key is deleted');

        }
    }catch(err){
        console.error('Error fetching category from Redis:', err);
    }
    
    res.status(200).json(new ApiResponse(200 , "Category deleted Succesfully"))
}
export {createCategory , getAllCategory , getOneCategory , updateCategory , deactivateCategory ,getAllProductsByCategory}