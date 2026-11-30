import { network } from "hardhat";

const { ethers } = await network.create();
const wallet = await ethers.deployContract("MultiUserWallet");
await wallet.waitForDeployment();
console.log("MultiUserWallet", await wallet.getAddress());
