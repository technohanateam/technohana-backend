import {v2 as cloudinary} from "cloudinary";
import dotenv from "dotenv";

dotenv.config()

cloudinary.config({
    cloud_name : process.env.CLOUDINARY_CLOUD_NAME,
    api_key : process.env.CLOUDINARY_API_KEY,
    api_secret : process.env.CLOUDINARY_API_SECRET,
    secure : true
})

// Cloudinary refuses plain delivery URLs for PDFs, so attachments are served through short-lived signed links.
export const withSignedAttachment = (requirement) => {
    const { attachment } = requirement
    if (!attachment?.publicId) return requirement
    const url = cloudinary.utils.private_download_url(attachment.publicId, null, {
        resource_type : "raw",
        type : "upload",
        attachment : false,
        expires_at : Math.floor(Date.now() / 1000) + 3600
    })
    return { ...requirement, attachment : { ...attachment, url } }
}

export default cloudinary;